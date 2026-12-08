# Testing and demo

## 1. Running the tests

```sh
npm test                # all tests, offline, no keys needed
npm run test:coverage   # the same, failing below 85 % lines, 85 % functions or 70 % branches
npm run lint
npm run format:check
npm run smoke -- https://promtwars-abc-nmiet.onrender.com   # read-only live checks
```

Tests use `node:test` and supertest. Every external dependency is injected:

- the clock,
- the store,
- the sign-in verifier (fake Firebase tokens such as `tok-owner` and `tok-staff`),
- Gemini (a scripted fake),
- and the logger.

This keeps runs offline and repeatable, including OAuth flows and real MCP client sessions over a
local port.

## 2. Test suites

| Folder               | Files | What it proves                                                                                                                             |
| -------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests/unit/`        | 30    | Profiler, types, personal data, relations, shapes, designer, executors, envelope, keys, audit chain, uploads, PostgreSQL snapshots, logger |
| `tests/integration/` | 18    | REST routes, members, keys, settings, changes, audit, uploads (540,000 rows in 8 MiB pieces), rate limits, logs, the rubric scenarios      |
| `tests/oauth/`       | 9     | Metadata, registration, client metadata documents, SSRF guard, redirect rules, authorize, token rotation, end-to-end OAuth                 |
| `tests/writes/`      | 4     | Propose, validate, confirm and undo, with conflicts and expiry                                                                             |
| `tests/security/`    | 4     | Security headers, invalid input on every route, masking, SQL injection through every tool                                                  |
| `tests/engine/`      | 3     | DuckDB tables, SQL building, table loading                                                                                                 |
| `tests/ai/`          | 3     | Gemini client, plan and configure: schema checks, cleaning, timeouts and fallbacks                                                         |
| `tests/mcp/`         | 1     | Protocol versions: the current revision and the 2025 revisions on the same endpoint                                                        |
| `tests/publish/`     | 2     | Connection kits and names                                                                                                                  |
| `tests/frontend/`    | 11    | Browser modules, page structure, contrast, no HTML-string writes, the page-weight budget                                                   |

### Rubric scenarios (`tests/integration/rubric-scenarios.test.js`)

Both scenarios read the files in [`examples/`](../examples/README.md) from disk and talk to the
server through a real MCP client.

1. **Orders, customers and policy become a linked, masked server with exact totals.**
   - `orders.customer_id → customers.customer_id` is detected, with overlap ≥ 0.8.
   - `customer_name`, `phone` and `email` are flagged as name, phone and email, and start
     restricted.
   - The owner hides `staff_note`.
   - A staff key gets masked phones (`98******38`), emails (`ka***@example.com`) and names
     (`K***`), and no `staff_note` at all. No raw phone or email appears anywhere in the answers.
   - `customer_overview` returns the exact order count and spend, computed independently from the
     CSV.
   - `search_knowledge` returns the refund passage.
   - The owner's `aggregate_orders` totals by status equal the CSV sums.
2. **Plain-English settings, then propose, confirm and undo with a valid audit chain.**
   - `/configure` turns "Never show customer phone numbers and add editor@acme.example as editor"
     into `phone: hidden` plus an editor member. Nothing changes until it is applied.
   - After applying, staff no longer see the phone field in answers or in tool descriptions.
   - "Make orders editable" adds the write tools for editors only.
   - The new editor proposes a status change (preview only), confirms it (the row changes, and
     reads see it at once), undoes it and confirms the undo (the row is restored).
   - `GET /audit` reports `chain.valid === true`, and no raw phone or email appears in the log.

## 3. Verification output

Run on the commit that added this document:

```
$ npm test
ℹ tests 465
ℹ pass 465
ℹ fail 0
$ npm run test:coverage
ℹ all files              |  93.13 |    94.20 |   95.23 |
$ npm run lint
> eslint .
$ npm run format:check
All matched files use Prettier code style!
```

## 4. Live checks (8 Dec 2026, https://promtwars-abc-nmiet.onrender.com)

Every check below is read-only. No servers were created on production.

**Smoke test** (`scripts/smoke.mjs`):

```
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

**Public MCP demos**, called with the MCP client SDK over `/mcp/<demo>/public`:

| Demo            | Tools listed | Call                                                                           | Result                                                                                                                                                               |
| --------------- | ------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo-skyroute` | 6            | `search_flights { filters: { status: "Delayed" }, limit: 3 }`                  | "16 flights record(s) match; showing 3.", source `flights` as of 2026-12-08                                                                                          |
| `demo-exchange` | 8            | `top_movers {}`                                                                | "biggest risers on 2026-12-07 out of 20: RIVX 2.03%, …"                                                                                                              |
| `demo-exchange` | 8            | `aggregate_daily_prices { metric: "avg", field: "close", group_by: "symbol" }` | "avg of close over 3600 daily_prices row(s) by symbol: overall 1392.54"                                                                                              |
| `demo-glow`     | –            | `POST /mcp/demo-glow/public`                                                   | `404`, as designed: Glow & Co. is a **private** demo (customers 300, orders 1,500, products 40, leads 80) and is tried through **Try instant demo** in the workspace |

**Planner** (`POST /api/plan`): `200` in about 0.6 s with `source: "template"`.

- `/healthz` reports the reason:
  `"ai":{"configured":true,"model":"gemini-flash-lite-latest","last":{"ok":false,"status":400,"reason":"FAILED_PRECONDITION"}}`.
- The service runs in Render's Oregon region (its DNS name points at `gcp-us-west1`), where the
  Gemini API is offered. Google still refuses calls from the host's network, before and after
  billing was turned on for the key's project. Google's developer forum has many reports of this
  check refusing cloud-host addresses in supported countries.
- The planner answers from templates, as designed.
- The same code and key answer with `source: "gemini"` from another network: 3 of 3 calls
  succeeded locally, taking 1.2 to 9.1 s, and a call through a local copy of the relay took 1.0 s.
- `GEMINI_BASE_URL` sends the calls through an HTTPS relay on another network
  ([MAINTENANCE.md](MAINTENANCE.md#6-troubleshooting)). No other change is needed.

**Headless Chrome** (DevTools protocol, page load only):

| Page        | API calls     | HTTP ≥ 400 | Failed loads | Console errors or warnings |
| ----------- | ------------- | ---------- | ------------ | -------------------------- |
| `/`         | `/api/demos`  | none       | none         | none                       |
| `/app.html` | `/api/config` | none       | none         | none                       |

**axe-core 4.14.1** (WCAG 2.0, 2.1 and 2.2 A/AA plus best practices): **0 violations** on `/` and
`/app.html`, at desktop and mobile widths. See the [accessibility report](accessibility/AXE_REPORT.md).

## 5. Demo script

A three-minute walkthrough for judges. No account is needed at any step.

1. **Home page** (`/`): MCP explained in plain words, with a live answer from the SkyRoute demo
   server. Show the public MCP link.
2. **Workspace** (`/app.html`): press **Try instant demo**. A guest session starts by itself, and
   a private Glow & Co. server is built. Show:
   - the MCP link
   - the tool list, each tool with its reason
   - masked fields in the blueprint
3. **Create from files:** attach the three files from `examples/` with "Bakery orders, customers
   and refund policy". Show:
   - the detected link between the tables
   - the personal-data flags
   - the twelve designed tools
4. **Test a tool as staff:** `search_customers` returns `98******38` and `ka***@example.com`.
5. **Change by asking:** "Never show customer phone numbers and add a teammate as editor". Show the
   proposal, apply it, and run the tool again: the phone field is gone.
6. **Connect an AI app:** create an access key, or connect with OAuth, from ChatGPT, Gemini CLI,
   VS Code, or desktop/web AI apps with custom MCP connectors. Ask "What did we sell by order
   status?" and get exact totals with sources.
7. **Human-approved write:** make orders editable, ask the AI app to mark an order delivered, and
   confirm. Then undo it, and show the audit log with `chain: valid`.

## 6. Interactive walkthrough notes

All steps above run directly on the live deployment (`https://promtwars-abc-nmiet.onrender.com`)
without an account, keeping this repository compact and well under the 10 MB limit.
