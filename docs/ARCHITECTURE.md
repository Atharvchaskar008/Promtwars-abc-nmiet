# Architecture

AgentCraft is one Node.js 24 service. It serves the website, the workspace, a REST API, an
OAuth 2.1 authorization server and the MCP endpoints of every server it hosts.

<img src="diagrams/architecture.svg" alt="AgentCraft system architecture: browser, chunk uploader, Express API, server build, DuckDB, PostgreSQL, Gemini and MCP endpoints used by AI apps">

## 1. Components

| Component   | Path                            | Responsibility                                                                                 |
| ----------- | ------------------------------- | ---------------------------------------------------------------------------------------------- |
| HTTP app    | `src/app.js`, `src/security.js` | Express 5, Helmet (strict CSP, no inline scripts or styles), CORS only on `/mcp`, body limits  |
| Config      | `src/config.js`                 | Validated environment, `LIMITS`, `BODY_LIMITS`, `RATE_LIMITS`                                  |
| REST routes | `src/routes/`                   | Servers, uploads, settings, members, keys, connections, audit, changes, demos, plan, configure |
| Ingest      | `src/ingest/`                   | CSV / JSON parsing, Markdown and text documents split into sections, name normalisation        |
| Engine      | `src/engine/`                   | DuckDB tables, profiler, types, personal data, relations, shapes, tool designer, executors     |
| Access      | `src/access/`                   | Access keys, scopes, masking, audit chain, rate limiters                                       |
| OAuth       | `src/oauth/`                    | Metadata, registration, client metadata documents (with SSRF guard), authorize, token, revoke  |
| MCP         | `src/mcp/`                      | A per-request MCP server built from the server's current design; protocol routing              |
| Writes      | `src/writes/`                   | Propose, validate, confirm, apply and undo                                                     |
| Store       | `src/store/`                    | Server records, chunked uploads, background builds, PostgreSQL snapshots and restore           |
| AI          | `src/ai/`                       | Gemini client, setup plans, plain-English settings, output cleaning                            |
| Identity    | `src/auth/`                     | Firebase ID-token verification (guest or Google), server roles                                 |
| Publish     | `src/publish/`                  | Per-app connection kit and an MCP registry entry (`server.json`)                               |
| Frontend    | `public/`                       | Website (`/`), workspace (`/app.html`), OAuth consent pages; plain ES modules, no build step   |

## 2. Data model and storage

There are two stores, each with one job.

| Store                            | Holds                                                                   | Where                                                        |
| -------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------ |
| **DuckDB** (`@duckdb/node-api`)  | Table rows, one database per MCP server                                 | `DATA_DIR/<server id>/data.duckdb`, or `:memory:` when unset |
| **PostgreSQL** (`pg`, e.g. Neon) | Server settings, profiles, members, key and token hashes, audit entries | `DATABASE_URL`; one `servers` table of JSON documents        |

- DuckDB runs with `memory_limit` 256 MB and 2 threads by default (`DUCKDB_MEMORY_LIMIT`,
  `DUCKDB_THREADS`). Its temporary files stay on the data disk and are capped at 4 GB.
- The control plane writes behind: every 5 seconds it saves only the servers whose snapshot hash
  changed. TLS is verified for non-local hosts, and the pool holds at most 3 connections.
- On start-up, servers are restored from PostgreSQL. A server whose DuckDB file is missing (for
  example after a restart without a disk) is marked `data_missing`, and the workspace asks for
  the files again.
- The three demo servers are rebuilt from `src/presets/` at every start and never saved.
- Without `DATABASE_URL`, everything lives in memory. A user's server expires 24 hours after its
  last use.

## 3. Main flows

### 3.1 Creating a server

<img src="diagrams/mcp-lifecycle.svg" alt="Lifecycle of an MCP server: upload, profile and personal-data check, tool design, connect, bound-parameter SQL, masked answer">

1. **Small tables** (up to 2 MB, pasted or attached) go inline in `POST /api/servers`. The
   server builds at once and the response is `201` with the owner's blueprint.
2. **Large files** (up to 1 GiB each; 200 MiB for guests):
   1. `POST /api/uploads` reserves space against the per-person, per-instance and free-disk
      limits.
   2. The browser sends 8 MiB pieces with `PUT /api/uploads/:id/chunks/:n`.
   3. `POST /api/servers` with `uploads` answers `202` and builds in the background. The server
      card polls and shows progress.
   4. Unfinished uploads are swept after one hour.
3. The build loads each table into DuckDB, profiles it with SQL over every row, detects relations
   and personal data, and designs the tools. Every decision is kept in the blueprint
   (`decisions`, `notes`, `counts`).

### 3.2 Answering a tool call

1. The AI app sends `POST /mcp/:serverId` with a bearer credential: an OAuth access token or an
   `ack_` key.
2. The credential is checked: right server (audience), not expired or revoked. The effective scope
   is `min(credential scope, the person's current role)`, recomputed on every request.
3. A fresh MCP server is built for the request from the server's current design. Tools above the
   scope are not listed, and calling one is the same as calling an unknown tool.
4. The executor validates the arguments with zod, builds SQL from allowlisted names and runs it
   with bound parameters.
5. The result goes into the standard envelope: `summary`, `data` (at most 50 rows and 32 KB),
   `rows_matched`, `sources` (dataset, version, as-of date), `masked_fields` and
   `untrusted_content`.
6. The call is appended to the hash-chained audit log, with personal values masked.

`/mcp/:serverId/public` serves only public tools, without a credential, and only when the server
is in public mode.

### 3.3 Connecting an AI app with OAuth 2.1

1. The AI app reads `/.well-known/oauth-protected-resource/mcp/:id` and
   `/.well-known/oauth-authorization-server/oauth/:id`.
2. It registers with `POST /oauth/:id/register`, or uses a client metadata document URL
   (fetched with an SSRF guard).
3. It sends the person to `/oauth/:id/authorize` with PKCE S256. The consent page names the app
   and the access. The person signs in, and must be the owner, an invited member (verified email)
   or match a domain rule.
4. The code (single use, 2 minutes) is exchanged at `/oauth/:id/token`. Access tokens last 1 hour.
   Refresh tokens last 30 days and rotate on every use; replaying an old one revokes the
   connection.

### 3.4 Changing data

<img src="diagrams/security-writes.svg" alt="Access control and human-approved writes: role cap, hidden and restricted fields, propose, confirm within 10 minutes, undo for 24 hours, hash-chained audit">

1. The owner marks a table editable. This is only allowed when it has a record key.
2. Editors see `propose_add_<table>`, `propose_update_<table>`, `confirm_change` and
   `undo_my_change`.
3. A proposal is validated: types, allowed values, dates and warnings for formula-like or
   instruction-like text. It is stored as pending, bound to the proposing connection, and expires
   in 10 minutes.
4. `confirm_change` applies it in a transaction, one write at a time per server. It is refused if
   the record changed in the meantime.
5. For 24 hours, `undo_my_change` creates an undo proposal that is confirmed the same way. The
   owner can undo any change from the workspace.

### 3.5 Plain-English settings

`POST /api/servers/:id/configure` turns "never show phone numbers and add asha@example.com as
editor" into a proposal of settings and members. It uses Gemini when configured and rules
otherwise. Nothing changes until the owner applies it through `PATCH /api/servers/:id/settings`
and `POST /api/servers/:id/members`. Settings are applied all-or-nothing, the tools are
re-designed at once, and the change is audited.

## 4. MCP protocol handling

- **Transport:** Streamable HTTP, served statelessly with one JSON response per request. There is
  no session to lose, and proxies that buffer event streams still work.
- **Protocol versions:**
  - The current revision goes through the SDK's handler.
  - Clients on the 2025 revisions (2025-03-26, 2025-06-18 and 2025-11-25) go through a JSON-mode
    transport with the same tools.
- **Server metadata:**
  - Instructions tell the AI app to quote sources and to treat flagged text as data.
  - Tool annotations mark read-only tools.
  - A manifest hash lets clients pin the tool set.

## 5. Limits

| Limit                             | Value                                                                     |
| --------------------------------- | ------------------------------------------------------------------------- |
| Tables per server                 | 5                                                                         |
| File size                         | 1 GiB (200 MiB for guests); inline 2 MiB                                  |
| Upload data per person / instance | 2 GiB (300 MiB guest) / 8 GiB                                             |
| Rows, columns                     | 50 million, 100                                                           |
| Documents                         | 10 × 200 KB                                                               |
| Tools per server                  | 20                                                                        |
| Tool answer                       | 50 rows, 32 KB, 1,000 characters per cell                                 |
| Servers                           | 2 per guest, 5 per signed-in person, 200 overall                          |
| Pending change / undo window      | 10 minutes / 24 hours                                                     |
| Rate limits (per minute)          | API 60, public API 120, MCP 120, plan 10, configure 20, upload chunks 600 |

## 6. Deployment topology

- **Production:** one Render web service (Docker, Starter plan, Singapore) with a 10 GB disk at
  `/var/data`, plus a Neon PostgreSQL database. There is one instance, because a server's tables
  live on that instance's disk. The health check is `/healthz`.
- **Live URL:** https://promtwars-abc-nmiet.onrender.com
- **Secrets** (`KEY_PEPPER`, `GEMINI_API_KEY`, `FIREBASE_*`, `DATABASE_URL`) are set in the Render
  dashboard and never stored in the repository. The browser receives only the public Firebase web
  config, from `GET /api/config`.

## 7. Failure modes

| Failure                               | Behaviour                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| Gemini slow, failing or not set       | Templates and rules answer; the response says `source: "template"`/`"rules"` |
| Configured Gemini model retired (404) | Switches to `gemini-flash-lite-latest` at once and stays on it               |
| No `DATABASE_URL` set                 | Servers, members and keys live in memory only                                |
| One server fails to restore           | Logged with its id and skipped; the others load                              |
| Disk lost (no `DATA_DIR` persistence) | Restored servers show `data_missing` and ask for the files again             |
| Upload abandoned                      | Swept after one hour; its reserved space is released                         |
| Free disk low                         | New uploads are refused before any byte is written                           |
