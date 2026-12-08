# AgentCraft

**MCP servers for small businesses, no code.** Describe your business, attach your spreadsheets
(up to 1 GB per file) and documents, and get a secure MCP server link that ChatGPT, Gemini CLI,
VS Code, and desktop/web AI apps with custom MCP connectors can use. You decide who sees what.

**Live app:** https://promtwars-abc-nmiet.onrender.com (no sign-up: the home page demos answer at
once, and the workspace starts a guest session by itself)

<img src="docs/diagrams/architecture.svg" alt="AgentCraft System Architecture">

## At a glance

- **No login or signup pages.**
  - The website (`/`) answers live MCP demos without any account, and its main button reads
    "Open workspace (no sign-up)".
  - In the workspace (`/app.html`), **Try instant demo** creates a working MCP server from the
    Glow & Co. sample in one click. Or type a request and press Enter. Either way, the first
    action starts an anonymous guest session in the background (Firebase Anonymous Auth) and the
    header shows "Guest mode".
  - Google sign-in is optional, in the header menu. It unlocks 1 GB files and team sharing by
    verified email.
  - The only other page is the OAuth consent step that an AI app opens when it connects to a
    private server.
- **Two databases, each for one job.**
  - **DuckDB** holds the table data: one database file per MCP server under `DATA_DIR`, or in
    memory when `DATA_DIR` is not set. Every tool answer is SQL with bound parameters.
  - **PostgreSQL** (`DATABASE_URL`, for example Neon) keeps servers, members, keys and the audit
    log across restarts. Without it, the app falls back to memory automatically.
- **Synthetic data for instant evaluation.** `npm run presets` (`scripts/generate-presets.js`)
  generates three fictional businesses: SkyRoute Airways, Glow & Co. and Demo Exchange Data. They
  have Indian-style personal fields, linked tables and a daily price series, so every tool can be
  tried with no upload ([details](#synthetic-sample-data)).
- **Verified** on the current code:
  - `npm test`: 465 of 465 tests pass, all offline.
  - `npm run test:coverage`: 93.13 % lines, 94.20 % branches, 95.23 % functions
    (thresholds 85 / 70 / 85).
  - `npm run lint`: no problems. `npm run format:check`: all files formatted.
  - `npm run smoke -- https://promtwars-abc-nmiet.onrender.com`: 11 of 11 checks pass on the live
    deployment.
- **Readable server logs.** One JSON line per event: `server listening`, `server created`,
  `upload complete`, `server built from uploads`, `configure proposal` and one per request. They
  hold ids and counts only. Tokens, keys, database passwords and email addresses are redacted
  ([example](#logs)).

## Hack2Skill evaluation summary

| Item                        | Answer                                                                                                                                                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vertical                    | **Industries**: MSMEs and small businesses (workflow automation, business analytics, intelligent decision-making)                                                                                                                                        |
| Problem                     | Small teams want AI apps on their own business data, but uploading spreadsheets leaks customer data and goes stale, and building an MCP server needs code, OAuth, masking and hosting                                                                    |
| Solution                    | A no-code builder that turns spreadsheets and documents into a hosted, secured MCP server for ChatGPT, Gemini CLI, VS Code, and desktop/web AI apps with custom MCP connectors                                                                           |
| Approach and logic          | Profile the data (types, keys, personal data, relations, shapes), design up to 20 tools from the owner's goals, answer with bound-parameter SQL, mask personal data, and let a person confirm every change ([details](docs/APPROACH_AND_METHODOLOGY.md)) |
| Tech stack                  | Node.js 24, Express 5, MCP TypeScript SDK v2, zod 4, DuckDB, PostgreSQL (Neon), Gemini, Firebase Authentication, plain HTML/CSS/ES modules, Docker on Render                                                                                             |
| Working methodology         | Injected dependencies and offline tests; security behaviour written test-first; CI runs format, lint and coverage thresholds; size and latency budgets enforced by tests                                                                                 |
| Synthetic data              | Seeded generator (`npm run presets`) for three fictional businesses, plus the bakery files in [`examples/`](examples/README.md); no real personal data                                                                                                   |
| No login wall               | The website demos need no account; the workspace starts an anonymous guest session on first use; Google sign-in is optional                                                                                                                              |
| Live URL                    | https://promtwars-abc-nmiet.onrender.com                                                                                                                                                                                                                 |
| Console and test proof      | 465 tests pass; coverage 93.13 / 94.20 / 95.23 % (lines / branches / functions); lint and format clean; axe-core 0 violations; live smoke 11/11; live pages load with no console errors and no HTTP errors ([proof](docs/TESTING_AND_DEMO.md))           |
| Assumptions and limitations | File-based data (no live database connectors yet), one service instance, 1 GB per file; see [section 10](#10-assumptions-and-limitations)                                                                                                                |

## Documentation

| Document                                                                                                                                                             | What it covers                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Approach and methodology](docs/APPROACH_AND_METHODOLOGY.md)                                                                                                         | Requirements, method, where AI is used, and the criteria-to-code-and-tests mapping |
| [Architecture](docs/ARCHITECTURE.md)                                                                                                                                 | Components, storage, request flows, protocol handling, limits, deployment          |
| [API and MCP reference](docs/API_AND_MCP.md)                                                                                                                         | REST routes, MCP endpoints, tool families, answer envelope, OAuth, rate limits     |
| [Testing and demo](docs/TESTING_AND_DEMO.md)                                                                                                                         | Test suites, verification output, live checks, a demo script                       |
| [Maintenance](docs/MAINTENANCE.md)                                                                                                                                   | Setup, deployment, operations, logs and troubleshooting                            |
| [Accessibility (axe-core)](docs/accessibility/AXE_REPORT.md)                                                                                                         | 0 violations on the live pages, desktop and mobile; raw results in JSON            |
| [Security](SECURITY.md)                                                                                                                                              | Threat model, mitigations and the tests behind each                                |
| Diagrams: [architecture](docs/diagrams/architecture.svg), [MCP lifecycle](docs/diagrams/mcp-lifecycle.svg), [security and writes](docs/diagrams/security-writes.svg) | Vector diagrams, readable in light and dark themes                                 |
| [Examples](examples/README.md)                                                                                                                                       | A fictional bakery: three files, example questions and expected masked answers     |

## Live walkthrough

Try every feature live with zero sign-up at https://promtwars-abc-nmiet.onrender.com (`/app.html` -> **Try instant demo**), or follow the step-by-step [demo script](docs/TESTING_AND_DEMO.md#5-demo-script) using the sample bakery files in [`examples/`](examples/README.md).

---

## 1. Vertical

**Industries.** AgentCraft covers three themes of the challenge:

- **Workflow automation:** AI apps can propose record updates, and a person confirms each one.
- **Business analytics:** totals and lists are computed by code, so everyone gets the same number.
- **Intelligent decision-making:** tools are designed from the business's own data and goals.
  Every access decision has a reason that the owner can read.

## 2. Problem

Small businesses want their teams and customers to use AI (ChatGPT, Gemini, desktop AI apps) on
their own business data: leads, stock, orders, bookings, complaints. Today they have two bad
options.

- **Upload spreadsheets into each AI app.** The whole file goes to an AI vendor, customers' phone
  numbers included. It can't be shared across apps or taken back, gives every team member
  different answers, and goes stale.
- **Build an MCP server.** That's minutes of work for a developer, but it needs code, OAuth
  sign-in, personal-data masking and hosting, which a non-technical team can't do.

The result: AI on real business data is either unsafe or out of reach for the businesses that need
it most.

## 3. Target audience

Owners of MSMEs and small businesses, and the teams inside them who are not developers:

- sales
- marketing
- inventory
- customer support
- scheduling
- finance

For example: a bakery owner, a clinic's front desk, or a twelve-person D2C brand.

## 4. Solution

AgentCraft turns the files a business already keeps into a **hosted, secured MCP server**. MCP
(Model Context Protocol) is the open standard that lets AI apps call tools on a server.

1. **Describe and attach.** In one box, the owner writes what the business needs ("Staff should
   check stock and today's orders") and attaches CSV, JSON, Markdown or text files. Pasting rows
   also works. Tables can be up to 1 GB per file (200 MB as a guest), for example a full Kaggle
   dataset; the browser sends them in 8 MB pieces and shows progress, and Cancel removes
   everything.
2. **AgentCraft builds the server.** It loads the tables into its own database, profiles every
   column and designs up to 20 business tools,
   each with a reason, such as `search_orders` or `inactive_customers`. Phone numbers, emails,
   PAN, GSTIN, Aadhaar-like and card numbers are found and masked.
3. **Connect.** The owner gets one MCP server link and, if needed, an access key: a password for
   one AI app. The page also gives step-by-step setup for ChatGPT, Gemini CLI, VS Code, and
   desktop/web AI apps with custom MCP connectors.
4. **Ask.** The team asks in plain words inside the AI app they already use. Answers come from the
   business's own data, with the source and date.
5. **Change by asking.** In the same box, the owner can type "hide phone numbers" or "add
   ravi@acme.in as editor". AgentCraft shows the proposed change, and nothing happens until the
   owner confirms.

The deliverable is a live MCP server, not a chatbot: conversations happen in the user's own AI app.

## 5. Approach and logic

- **Context-aware tool design.** A profiler detects field types, keys, dates, money, categories
  and personal data. A designer then maps the owner's goals (sales, marketing, customers, finance,
  operations, support) to tool families: search, aggregate, overdue, segments, status breakdowns,
  knowledge search over documents, and propose/confirm edits. Tools that the data can't support
  are not made.
- **Deterministic answers.** Each table lives in an embedded DuckDB database on the server's disk.
  Totals, filters and lists are SQL written by AgentCraft, never by the AI app:
  - every value is a bound parameter, never part of the SQL text
  - table and column names come only from the table's own profile (an allowlist)
  - arguments are enum-limited, and each answer has at most 50 rows and 32 KB
  - documents use BM25 search

  There is no generic SQL tool, and tools make no outbound HTTP calls. In a 1 GB test on a laptop
  (17 million rows), a total took about 0.4 seconds.

- **Gemini where it helps, never where it must be exact.** Gemini (`gemini-flash-lite-latest`, JSON
  schema output, 12-second timeout) turns a plain-English description into a setup plan, and a
  plain-English request into a proposed settings change. It sees only a profile (field names,
  types, counts), never rows. Its output is cleaned and validated, and rule-based templates take
  over if it is slow or unavailable.
- **Access model.**
  - Nobody has to sign up. The first request in the workspace starts an anonymous Firebase guest
    session in the background. Google sign-in is optional and unlocks 1 GB files and team sharing
    by verified email.
  - AI apps sign in through OAuth 2.1 with PKCE, or use a personal `ack_` access key that is stored
    only as a keyed hash.
  - Every credential is bound to one server.
  - The effective scope is re-checked on every request (public < staff < editor). Removing a person
    ends their access at once.
- **Human in the loop.** AI apps can only _propose_ changes. A person confirms each change within
  10 minutes and can undo it for 24 hours. Every answer and change is written to a SHA-256
  hash-chained audit log.

## 6. Tech stack

| Layer      | Choice                                                                              |
| ---------- | ----------------------------------------------------------------------------------- |
| Runtime    | Node.js 24, ES modules                                                              |
| HTTP       | Express 5, Helmet (strict CSP), express-rate-limit                                  |
| MCP        | Official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `node`)             |
| Validation | zod 4                                                                               |
| Tables     | DuckDB (`@duckdb/node-api`): one file per MCP server, or in memory                  |
| Settings   | PostgreSQL (`pg`, for example Neon): servers, members, keys, audit; memory fallback |
| AI         | Google Gemini via `@google/genai`                                                   |
| Identity   | Firebase Authentication: automatic guest session, optional Google; `firebase-admin` |
| Frontend   | Plain HTML, CSS and ES modules; no framework, no build step                         |
| Media      | Optional images and captioned videos from Cloudinary                                |
| Tests      | `node:test`, supertest, the MCP client SDK for end-to-end MCP tests                 |
| Hosting    | Docker image for Render with a 10 GB disk (`render.yaml`) or Cloud Run              |

## 7. How it works

```
Owner's files ──► chunked upload (8 MB pieces, quotas) ──► DuckDB table (typed columns)
                 └► profile (types, keys, personal data) ──► design tools from goals
                                                              └► blueprint + masking rules
AI app ──► /mcp/:serverId ──► OAuth token or access key ──► role check ──► SQL tool
          ──► masked answer ──► audit log
          ──► propose change ──► owner confirms ──► row updated (undo for 24 hours)
```

- **Uploads:** `POST /api/uploads` reserves space, `PUT /api/uploads/:id/chunks/:n` writes each
  piece, and creating the server answers at once while the data loads in the background. The
  server card shows the progress.
- **Storage:** table data stays in `DATA_DIR/<server id>/data.duckdb`. Servers, members, keys and
  the audit log are saved to PostgreSQL every 5 seconds when `DATABASE_URL` is set, and restored
  at start-up.

- **Website (`/`):** explains MCP in plain words and shows a diagram with a live answer from a
  sample airline's MCP server. It also has an owner roadmap, a plan suggester and live demos.
- **Workspace (`/app.html`):** one composer. Describe and attach files to create an MCP server.
  There is no sign-up step: the first request, or the **Try instant demo** button, starts a guest
  session by itself. With a server open, type a change request.
  The result card shows:
  - the MCP server link
  - a "Create access key" button (the key is shown once)
  - a "Test connection" button
  - setup steps for each app
  - the tool list
  - "Manage", for members, keys, connected apps and the audit log
- **MCP endpoints:**
  - `/mcp/:serverId`: always needs sign-in or a key.
  - `/mcp/:serverId/public`: public tools only, and only in public mode.
- **Sample businesses**, rebuilt at start-up from synthetic data (below).

### Synthetic sample data

`scripts/generate-presets.js` (`npm run presets`) writes the three sample businesses to
`src/presets/<id>/`. It uses a seeded random generator (mulberry32, seed 2026) and a fixed date
(7 Dec 2026), so every run produces the same files and tests can check exact answers. The data is
fictional but shaped like Indian small-business records: Indian names and cities, 10-digit mobile
numbers, `example.com` emails and amounts in rupees, so the personal-data masking shows.

| Sample                    | Tables (rows) and documents                                                                  | What it lets you try                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| SkyRoute Airways          | flights (120, public), customers (200), bookings (600), complaints (150); 3 policy documents | linked tables (bookings → customers and flights), overdue complaints, a planted prompt-injection text that is flagged |
| Glow & Co. (D2C skincare) | customers (300), orders (1,500), products (40), leads (80); 2 documents                      | customer segments, inactive customers, order totals, lead follow-ups                                                  |
| Demo Exchange Data        | daily prices (3,600: 20 fictional symbols × 180 days, open/high/low/close/volume, public)    | time series: `price_trend`, `top_movers`, `compare_symbols`                                                           |

They are loaded at start-up as demo servers, so the home page and the public MCP links
(`/mcp/demo-skyroute/public`, `/mcp/demo-exchange/public`) answer with no upload and no account.

### Project layout

```
src/
  ai/         Gemini client, plan and configure assistants, output cleaning
  access/     keys, scopes, masking, audit log, rate limits
  auth/       Firebase verification, server roles
  engine/     DuckDB tables, profiler, tool designer, SQL executors, personal-data checks
  ingest/     CSV, JSON and document parsing with limits
  mcp/        per-request MCP server, instructions, HTTP route
  oauth/      OAuth 2.1 authorization server (PKCE, client metadata, SSRF guard)
  publish/    connection kit per AI app, MCP registry entry
  routes/     REST API for the website and workspace
  store/      server records, chunked uploads, background builds, PostgreSQL snapshots
  writes/     propose / confirm / undo changes
public/       website, workspace, CSS and browser modules
scripts/      synthetic data generator, smoke test, Cloud Run deploy
tests/        unit, integration, MCP, OAuth, security, frontend and rubric scenario tests
docs/         approach, architecture, API and MCP, testing and demo, maintenance; SVG diagrams
examples/     fictional bakery files with example questions and expected answers
```

## 8. Run locally

Requires Node.js 24 or newer.

```sh
npm ci
cp .env.example .env      # then fill in the values below
npm start                 # http://localhost:8080
```

| Variable                                | Needed for                              | Notes                                                                                                    |
| --------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `KEY_PEPPER`                            | access keys and OAuth tokens            | 32+ random bytes: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`       |
| `FIREBASE_*`                            | sign-in                                 | Firebase web app config; enable the Google and Anonymous providers                                       |
| `GEMINI_API_KEY`                        | AI plans and change requests (optional) | Without it, rule-based templates are used                                                                |
| `GEMINI_BASE_URL`                       | an HTTPS relay for Gemini (optional)    | Only for hosts whose network Google refuses; see [MAINTENANCE.md](docs/MAINTENANCE.md#6-troubleshooting) |
| `PUBLIC_BASE_URL`                       | links shown to AI apps                  | Your public https URL when deployed                                                                      |
| `DATA_DIR`                              | keeping uploaded tables on disk         | Without it, tables live in memory and uploads go to the system temp folder                               |
| `DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS` | database memory and CPU                 | Defaults `256MB` and `2`, which suit a 512 MB host                                                       |
| `DATABASE_URL`                          | keeping servers across restarts         | PostgreSQL URL; without it, servers, keys and members live in memory                                     |

Checks:

```sh
npm test               # all tests
npm run test:coverage  # with line, function and branch thresholds
npm run lint
npm run format:check
npm run smoke -- http://localhost:8080   # end-to-end checks against a running server
```

### Test from another device

A quick tunnel gives your local server a temporary public https address, so a phone or a hosted
MCP client can reach it. It is for testing only: the address changes on every restart and your
computer must stay on.

1. Install `cloudflared` (on Windows: `winget install --id Cloudflare.cloudflared -e`).
2. Run `npm start`, then in a second terminal `cloudflared tunnel --url http://localhost:8080`.
3. Put the printed `https://<words>.trycloudflare.com` address in `.env` as `PUBLIC_BASE_URL` and
   restart `npm start`.
4. Add `<words>.trycloudflare.com` to Firebase → Authentication → Settings → Authorized domains.
5. Open the address on the other device, create a server and connect any MCP client to its link.

### Deploy

- **Render (recommended):** `render.yaml` describes a Docker web service on the Starter plan with
  a 10 GB disk at `/var/data`, one instance, and a health check on `/healthz`. Create it as a
  Blueprint and fill in the secret values (`KEY_PEPPER`, `GEMINI_API_KEY`, `FIREBASE_*`,
  `DATABASE_URL`) in the dashboard. The Free plan also works, but it has no disk, so uploaded
  tables are cleared when it sleeps; their servers then ask for the files again.
- **PostgreSQL:** any managed PostgreSQL works, for example a free Neon project. Use its pooled
  connection string with `sslmode=require`. The table is created on first start.
- **Cloud Run:** store `GEMINI_API_KEY` and `KEY_PEPPER` in Secret Manager, export the public
  settings and run `sh scripts/deploy.sh`. Cloud Run has no disk, so tables stay in memory.
- **Firebase:** add the deployed domain to Authentication → Settings → Authorized domains.
- **One instance only:** live MCP sessions and uploads in progress belong to one process.

## 9. Security, testing and accessibility

- **Security:**
  - Strict Content-Security-Policy, with no inline scripts or styles.
  - Pages never write HTML strings; there is a test for this.
  - Rate limits per person and per IP.
  - Input size limits on every route.
  - An SSRF guard on OAuth client-metadata fetches, the only requests sent to an address a user
    supplies.
  - SQL with bound parameters and allowlisted names only; tests send hostile text to every tool.
  - Upload quotas per person and for the whole service, a free-disk check, and a sweeper that
    deletes unfinished uploads after an hour.
  - Keys and tokens are stored only as keyed hashes.
  - Prompt-injection text in data is flagged and returned as data.
  - See [SECURITY.md](SECURITY.md) for the threat model and the tests behind each control.
- **Testing:** 465 tests, all offline:
  - unit tests (engine, ingest, masking, uploads, PostgreSQL snapshots)
  - REST integration tests
  - full OAuth flows
  - real MCP client sessions
  - security headers, invalid input and SQL injection
  - a 540,000-row upload in 8 MB pieces, and a 300,000-row total checked exactly
  - frontend modules and static page checks (labels, heading order, contrast, size budget)
  - rubric scenarios over the bakery examples: linked tables, masking, hidden fields, exact
    totals, plain-English settings, and propose → confirm → undo with a valid audit chain
- **Accessibility:** WCAG 2.2 AA. axe-core 4.14.1 on the live `/` and `/app.html`, at desktop and
  mobile widths, finds **0 violations** ([report](docs/accessibility/AXE_REPORT.md)). Also:
  - colour contrast is checked by a test
  - skip links, labelled fields and visible focus
  - live regions for status messages
  - keyboard-only flows
  - reduced-motion support
  - layouts from 320 px up
  - videos only with captions or a transcript, never autoplaying
- **Efficiency:**
  - no framework or build step
  - the whole site is under 250 KB, with a test enforcing the budget
  - decorative canvas animation only while visible

### Verification

Output on this version of the code:

```
$ npm test
ℹ tests 465
ℹ pass 465
ℹ fail 0
$ npm run test:coverage
ℹ file                   | line % | branch % | funcs % | uncovered lines
ℹ all files              |  93.13 |    94.20 |   95.23 |
$ npm run lint
> eslint .
$ npm run format:check
All matched files use Prettier code style!
$ npm run smoke -- https://promtwars-abc-nmiet.onrender.com
Smoke test: https://promtwars-abc-nmiet.onrender.com
PASS  health (first request, includes any cold start) (800 ms)
PASS  home page with a strict content security policy
PASS  site icon is served (no missing-favicon error in the browser console)
PASS  browser config names its public base URL (Google sign-in configured)
PASS  demo servers include demo-exchange (3 demos)
PASS  public MCP URL lists tools without sign-in (8 tools)
PASS  public tool call answers
PASS  private MCP URL asks for sign-in (401 + WWW-Authenticate)
PASS  protected resource metadata uses the public base URL
PASS  authorization server metadata
PASS  plan from a business description (source: template)
All 11 checks passed in 2.9 s
```

More output, including the live MCP calls and the headless browser check, is in
[docs/TESTING_AND_DEMO.md](docs/TESTING_AND_DEMO.md).

### Logs

`src/logger.js` writes one JSON line per event to the console. Every line is redacted: bearer
tokens, `ack_` keys, OAuth codes, API keys, database passwords and email addresses never appear.
Milestone lines hold ids and counts only. Real lines from a run (timestamps removed) that uploaded
a 50,000-row CSV, asked to "add ravi@acme.in as editor" and copied a sample:

```json
{"level":"info","msg":"server listening","port":8080,"baseUrl":"http://localhost:8080","engine":"duckdb","database":true,"dataDir":true,"demos":3,"maxTableBytes":1073741824,"maxRows":50000000}
{"level":"info","msg":"upload started","kind":"csv","bytes":3054903,"chunks":12}
{"level":"info","msg":"upload complete","chunks":12}
{"level":"info","msg":"server build started","id":"s-e8a7f74957db64ddc287","files":1,"bytes":3054903}
{"level":"info","msg":"server built from uploads","id":"s-e8a7f74957db64ddc287","mode":"private","datasets":1,"tools":6,"rows":50000,"bytes":3054903,"ms":1152}
{"level":"info","msg":"configure proposal","id":"s-e8a7f74957db64ddc287","mode":"private","datasets":1,"tools":6,"source":"rules","settings":0,"members":1}
{"level":"info","msg":"server created","id":"s-05d69710f36d91d6734b","mode":"public","datasets":4,"tools":20,"source":"preset"}
```

## 10. Assumptions and limitations

- **Storage.** Table data stays on the host's disk, and server settings in PostgreSQL. Without
  `DATABASE_URL`, servers, keys and connections live only in memory and are lost on restart. A
  user's server is removed 24 hours after its last use; the samples are rebuilt at start-up.
- **One instance.** Uploads in progress and live MCP sessions belong to one process, so the
  service runs as a single instance.
- **Free hosting plans** have no disk: uploaded tables are lost when the service sleeps, and their
  servers show "data not available" until the files are uploaded again.
- **Accepted inputs:**
  - Tables: up to 5 per server, each up to 1 GB (200 MB for guests), 50 million rows and 100
    columns. Pasted tables up to 2 MB.
  - Uploads: 2 GB in total per Google account (300 MB per guest) and 8 GB for the whole service.
  - Documents: up to 10, each up to 200 KB.
  - No live database or API connections yet.
- **Quick tunnels** (see "Test from another device") are for testing only, not for real users.
- **Guests** keep two servers each and can't be added as members; membership uses verified email.
- **AI apps** must support MCP with OAuth or custom headers. Hosted apps need the public https
  address, not `localhost`.
- **Roadmap:**
  - Re-upload with a schema diff.
  - Google Sheets sync.
  - An Android companion app for one-tap approval of AI-proposed changes.
  - On-chain anchoring of the audit log.

## 11. Live link

**Live app:** https://promtwars-abc-nmiet.onrender.com

- The sample businesses on the home page answer without sign-in.
- The public MCP links work in any MCP client with no account:
  `https://promtwars-abc-nmiet.onrender.com/mcp/demo-skyroute/public` and
  `https://promtwars-abc-nmiet.onrender.com/mcp/demo-exchange/public`.
- In the workspace (`/app.html`), **Try instant demo** creates a private server of your own in one
  click.
