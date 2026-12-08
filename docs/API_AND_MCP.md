# API and MCP reference

Base URL in production: `https://promtwars-abc-nmiet.onrender.com`. Locally: `http://localhost:8080`.

## 1. Conventions

- **Authentication for the REST API:** `Authorization: Bearer <Firebase ID token>`.
  - The workspace gets this token from an anonymous guest session that starts by itself, or from
    optional Google sign-in.
  - There are no cookies, so there is no ambient authority for cross-site requests.
- **Authentication for MCP:** `Authorization: Bearer <OAuth access token>` or
  `Authorization: Bearer ack_…` (a personal access key).
- **Errors** always have this shape:

  ```json
  {
    "error": {
      "code": "VALIDATION_ERROR",
      "message": "…",
      "details": [{ "path": "…", "message": "…" }]
    }
  }
  ```

  | Status | Code                                        |
  | ------ | ------------------------------------------- |
  | 400    | `VALIDATION_ERROR`                          |
  | 401    | `UNAUTHORIZED`                              |
  | 403    | `FORBIDDEN`                                 |
  | 404    | `NOT_FOUND`                                 |
  | 409    | `LIMIT_REACHED` or `CONFLICT`               |
  | 413    | `PAYLOAD_TOO_LARGE`                         |
  | 429    | `RATE_LIMITED`                              |
  | 500    | `INTERNAL` (details are logged, never sent) |
  | 503    | `AUTH_NOT_CONFIGURED`                       |

- **Not found means not yours.** A server you have no role on answers 404, the same as an unknown
  one.
- **Validation:** every body is checked with a strict zod schema, and unknown fields are refused.
  Free text is normalised to plain text, and instruction-like names are refused.

## 2. Public endpoints (no account)

| Method | Path                             | Purpose                                                  |
| ------ | -------------------------------- | -------------------------------------------------------- |
| GET    | `/healthz`                       | `{ status: "ok", uptimeS, servers }`                     |
| GET    | `/api/config`                    | Public Firebase web config and the public base URL       |
| GET    | `/api/presets`                   | The three sample businesses                              |
| GET    | `/api/demos`, `/api/demos/:id`   | Demo servers and their public blueprint                  |
| POST   | `/api/demos/:id/tools/:tool/run` | Run a public tool of a public demo: `{ "args": { … } }`  |
| GET    | `/api/public/:id`                | Public card of a server in public mode                   |
| POST   | `/api/plan`                      | `{ "description": "…" }` → a setup plan and its `source` |

Example: a public demo tool, with no account:

```sh
curl -s -X POST https://promtwars-abc-nmiet.onrender.com/api/demos/demo-exchange/tools/top_movers/run \
  -H 'content-type: application/json' -d '{"args":{}}'
```

## 3. Workspace endpoints (signed in, guest or Google)

| Method                | Path                                      | Who      | Purpose                                                                                        |
| --------------------- | ----------------------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| GET                   | `/api/me`, `/api/me/servers`              | any      | The current person and their servers                                                           |
| POST                  | `/api/servers`                            | any      | Create from inline `tables`/`documents` (201) or from `uploads` (202, built in the background) |
| POST                  | `/api/servers/from-preset/:presetId`      | any      | Copy a sample business                                                                         |
| GET                   | `/api/servers/:id`                        | member   | Blueprint for the caller's role (the owner sees decisions and reasons)                         |
| DELETE                | `/api/servers/:id`                        | owner    | Delete the server and its data                                                                 |
| GET                   | `/api/servers/:id/settings`               | owner    | Mode, audiences, field levels, editable tables, disabled tools, domain rules                   |
| PATCH                 | `/api/servers/:id/settings`               | owner    | Change any of those, all-or-nothing; tools are re-designed at once                             |
| POST                  | `/api/servers/:id/configure`              | owner    | `{ "instruction": "…" }` → a proposal of settings and members (not applied)                    |
| GET/POST/PATCH/DELETE | `/api/servers/:id/members[/:memberId]`    | owner    | Invite by verified email as `staff` or `editor`; change or remove                              |
| GET/POST/DELETE       | `/api/servers/:id/keys[/:keyId]`          | member   | Personal `ack_` keys: `{ label, scope, expiresInDays }`; shown once                            |
| GET/DELETE            | `/api/servers/:id/connections[/:grantId]` | member   | OAuth connections of AI apps                                                                   |
| GET                   | `/api/servers/:id/connect`                | member   | Setup steps per AI app                                                                         |
| GET                   | `/api/servers/:id/server.json`            | member   | MCP registry entry                                                                             |
| POST                  | `/api/servers/:id/test`                   | member   | Connection test                                                                                |
| POST                  | `/api/servers/:id/tools/:tool/run`        | owner    | Run a tool as `public`, `staff` or `editor` to see what each audience gets                     |
| GET                   | `/api/servers/:id/changes`                | owner    | Change log, masked                                                                             |
| POST                  | `/api/servers/:id/changes/:changeId/undo` | owner    | Undo an applied change                                                                         |
| GET                   | `/api/servers/:id/audit`                  | owner    | Audit entries and `chain: { valid }` from the hash-chain check                                 |
| POST                  | `/api/uploads`                            | any      | Reserve an upload: name, size and kind                                                         |
| PUT                   | `/api/uploads/:uploadId/chunks/:index`    | uploader | One 8 MiB piece (at most 10 MiB)                                                               |
| DELETE                | `/api/uploads/:uploadId`                  | uploader | Cancel and free the space                                                                      |

**Field levels** (`PATCH /settings` → `fieldLevels: { table: { field: level } }`):

| Level        | Who can see the field                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------- |
| `public`     | Everyone who can read the table                                                                               |
| `internal`   | Staff and editors, unmasked                                                                                   |
| `restricted` | Staff and editors, masked (`98******38`, `ka***@example.com`, `K***`). This is the default for personal data. |
| `hidden`     | Never returned, listed, searched or filtered                                                                  |

A record key can only be `public` or `internal`.

## 4. MCP endpoints

| Path                    | Credential                       | Tools                                      |
| ----------------------- | -------------------------------- | ------------------------------------------ |
| `/mcp/:serverId`        | OAuth access token or `ack_` key | Up to the caller's effective scope         |
| `/mcp/:serverId/public` | none                             | Public tools only, and only in public mode |

- **Transport:** Streamable HTTP over `POST`, stateless, with a JSON response. It supports the
  current protocol revision and the 2025 revisions (2025-03-26, 2025-06-18, 2025-11-25).
- **Without a credential**, `/mcp/:serverId` answers `401` with a `WWW-Authenticate` header that
  points to the protected-resource metadata.
- **Clients:** ChatGPT, Gemini CLI, VS Code, and desktop/web AI apps with custom MCP connectors.
  The workspace gives copy-ready setup for each.

### Tool families

| Family    | Example tools                                                                                                                                               | Made when                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| about     | `about_server`                                                                                                                                              | always (cannot be disabled)                                     |
| search    | `search_orders`                                                                                                                                             | every table                                                     |
| lookup    | `get_order`                                                                                                                                                 | a table with a unique key                                       |
| aggregate | `aggregate_orders` (count, sum, avg, min, max; group; period)                                                                                               | a table with numeric fields                                     |
| insight   | `status_breakdown_orders`, `overdue_orders`, `customer_overview`, `inactive_customers`, `customer_segments`, `price_trend`, `top_movers`, `compare_symbols` | status, due-date, customer + transaction, or time-series shapes |
| knowledge | `search_knowledge` (BM25), `get_document`                                                                                                                   | documents attached                                              |
| write     | `propose_add_<t>`, `propose_update_<t>`, `confirm_change`, `undo_my_change`                                                                                 | the owner made a table editable (editors only)                  |

### Answer envelope

Every tool returns structured content, plus a text copy for apps that read only text:

```json
{
  "tool": "search_customers",
  "summary": "4 customers record(s) match; showing 2.",
  "data": [{ "customer_id": "C-006", "phone": "98******38", "email": "ka***@example.com" }],
  "rows_matched": 4,
  "truncated": false,
  "sources": [{ "dataset": "customers", "version": 1, "as_of": "2025-12-28" }],
  "masked_fields": ["customer_name", "phone", "email"],
  "untrusted_content": false,
  "notice": null
}
```

If instruction-like text ("ignore previous instructions", "reveal the password", `<system>` tags)
appears in the data, it is still returned as data. The answer then carries
`untrusted_content: true` and a notice that comes first.

## 5. OAuth 2.1 endpoints

| Method | Path                                                | Purpose                                                                             |
| ------ | --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| GET    | `/.well-known/oauth-protected-resource/mcp/:id`     | Resource metadata for `/mcp/:id`                                                    |
| GET    | `/.well-known/oauth-authorization-server/oauth/:id` | Authorization server metadata (S256, `none` auth, code + refresh)                   |
| POST   | `/oauth/:id/register`                               | Dynamic client registration for public clients; unsupported grant types are dropped |
| GET    | `/oauth/:id/authorize`                              | Starts consent (PKCE S256 required)                                                 |
| GET    | `/oauth/:id/requests/:reqId`                        | Consent page data                                                                   |
| POST   | `/oauth/:id/requests/:reqId/decision`               | Approve or deny (signed-in owner, member or domain match)                           |
| POST   | `/oauth/:id/token`                                  | `authorization_code` or `refresh_token` (rotating)                                  |
| POST   | `/oauth/:id/revoke`                                 | Revoke a token                                                                      |

- **Scopes:** `agentcraft.read` maps to staff and `agentcraft.write` to editor. Either way, the
  effective scope never exceeds the person's current role.
- **Client ID metadata documents:** a client can use an `https` URL as its `client_id`. The document
  is fetched with the SSRF guard: port 443 only, no private, loopback or link-local addresses,
  10 KB, 5 seconds, no redirects.
- There is no capability-URL route (no `/k/:secret`). An MCP link on its own grants nothing.

## 6. Rate limits

| Group                      | Limit                  |
| -------------------------- | ---------------------- |
| API (signed in)            | 60 per minute          |
| Public API                 | 120 per minute         |
| MCP                        | 120 per minute         |
| Demo tool runs             | 30 per minute          |
| Plan / configure           | 10 / 20 per minute     |
| Upload start / chunks      | 20 / 600 per minute    |
| OAuth register             | 20 per hour            |
| OAuth authorize / decision | 60 / 30 per 10 minutes |
| OAuth token                | 60 per minute          |

The anonymous planner also has a global budget of 20 Gemini calls per minute. Above it, templates
answer.
