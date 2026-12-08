# Approach and methodology

This document explains how AgentCraft was designed and built, and maps each evaluation criterion
to the code and tests that support it. For the system design, see
[ARCHITECTURE.md](ARCHITECTURE.md).

## 1. The problem, framed as requirements

Small businesses (MSMEs) keep their operations in spreadsheets and documents: orders, customers,
stock, bookings, complaints and policies. Their teams already use AI apps such as ChatGPT, Gemini
CLI, VS Code, and desktop/web AI apps with custom MCP connectors. But the two ways to connect those
apps to business data both fail:

| Option today                     | Why it fails a small business                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| Upload the spreadsheet to the AI | Customer phone numbers go to an AI vendor; every person gets different, stale data |
| Build an MCP server              | Needs code, OAuth, masking and hosting, which a non-technical team cannot do       |

From this we derived five requirements, and every design decision traces back to one of them:

1. **No code and no sign-up wall:** an owner describes the business and attaches files; that is
   all.
2. **Exact answers:** totals and lists must be computed by code, never estimated by a language
   model.
3. **Private by default:** personal data is detected and masked before any AI app sees it.
4. **People stay in control:** AI apps can only propose changes; a person confirms each one.
5. **Works with the AI apps people already use:** standard MCP and OAuth 2.1, nothing proprietary.

## 2. Method: profile, design, serve

AgentCraft does not ask the owner to configure tools. It reads the data and decides.

1. **Profile** (`src/engine/profile.js`, `types.js`, `pii.js`, `shapes.js`, `tables.js`).
   - Each column gets a type: id, integer, number, currency, date, datetime, email, phone,
     boolean, category or text. A type is chosen when at least 95 % of values fit it.
   - Indian conventions are understood: ₹ / Rs / INR prefixes, lakh digit grouping
     (`1,00,000`), and DD/MM/YYYY dates. Impossible dates are rejected.
   - Personal data is found by value (at least 60 % of values must match): emails, Indian
     mobile numbers, PAN, GSTIN, Aadhaar-like numbers, and card numbers with a Luhn check. It is
     also found by name, such as `customer_name`, address, pincode and date of birth.
   - Relations between tables are found from the data: a column links to another table's key
     when at least 80 % of its values exist there.
   - Each table gets a shape, with a reason: entity, transaction (date + amount + link),
     time series, or status.
2. **Design** (`src/engine/designer.js`, `src/engine/executors/*`, `src/writes/propose.js`).
   - The owner's goals (sales, marketing, customers, finance, operations, support) and the data
     shapes select tool families: search, lookup, aggregate, status breakdown, overdue,
     customer overview, inactive customers, segments, time-series trends, top movers, knowledge
     search and propose/confirm/undo.
   - At most 20 tools. Each tool has a written reason, a scope (public, staff or editor) and a
     fixed description template. Tools the data cannot support are not made. Tools left out
     because of the cap are reported, never silently dropped.
3. **Serve** (`src/mcp/*`, `src/oauth/*`, `src/access/*`).
   - MCP Streamable HTTP with OAuth 2.1 + PKCE, or a personal `ack_` access key.
   - Every call runs SQL with bound parameters against the server's own DuckDB database.
   - Every answer returns masked, with its sources and as-of date, and is written to a
     hash-chained audit log.

## 3. Where AI is used, and where it is not

| Step                                    | Who does it                    | Why                                                           |
| --------------------------------------- | ------------------------------ | ------------------------------------------------------------- |
| Turn a description into a setup plan    | Gemini, with template fallback | Language understanding helps; mistakes are cheap and visible  |
| Turn "hide phone numbers" into settings | Gemini, with rule fallback     | Same; the owner previews and confirms before anything changes |
| Column types, personal data, relations  | Deterministic code             | Must be explainable and repeatable                            |
| Tool design and descriptions            | Deterministic templates        | Prevents tool poisoning from uploaded text                    |
| Every number, list and lookup           | SQL in DuckDB                  | Everyone gets the same, exact answer                          |
| Writing data                            | A person confirms              | AI apps can only propose                                      |

Gemini (`gemini-flash-lite-latest` by default) sees only a **profile**: table and field names,
types, row counts and allowed category values. It never sees rows or masked values. Its output must
match a JSON schema and is cleaned and validated. If it is slow (12-second timeout), unavailable
or invalid, rule-based templates answer instead, and the response says which (`source: "gemini"`
or `"template"` / `"rules"`). The product is fully usable without a Gemini key.

## 4. Data used for building and evaluation

- **Synthetic presets** (`scripts/generate-presets.js`, `npm run presets`): three fictional
  businesses (SkyRoute Airways, Glow & Co., Demo Exchange Data). They are generated with a seeded
  random generator (mulberry32, seed 2026) and a fixed date (7 Dec 2026), so tests can check exact
  answers. They load at start-up as live demo servers.
- **Examples** (`examples/`): a small fictional bakery (orders, customers, policy). The examples
  README shows example questions and the expected masked outputs, and
  `tests/integration/rubric-scenarios.test.js` checks them end to end.
- **No real personal data** anywhere: emails use `example.com`, and phone numbers are made up.

## 5. Engineering methodology

- **Small modules by concern** (`src/engine`, `src/access`, `src/oauth`, `src/writes`, …), ES
  modules, JSDoc on exported functions, and zod schemas at every boundary.
- **Dependencies are injected** (clock, store, sign-in verifier, Gemini client, logger), so the
  whole system, including OAuth and MCP sessions, is tested offline and deterministically.
- **Tests first for security behaviour:** each threat in [SECURITY.md](../SECURITY.md) names the
  tests that prove its mitigation.
- **Quality gates in CI** (`.github/workflows/ci.yml`): `format:check`, `lint` and
  `test:coverage` with thresholds of 85 % lines, 70 % branches and 85 % functions.
- **Budgets enforced by tests:** `public/` under 250 KB (JS under 120 KB, CSS under 40 KB), at
  most 50 rows and 32 KB per tool answer, and a latency budget for every designed tool.
- **Observable by design:** one redacted JSON log line per event (`src/logger.js`).

## 6. Hack2Skill criteria mapping

| Criterion                        | How AgentCraft meets it                                                                                                     | Code                                                                                                                             | Tests                                                                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Problem statement alignment      | Industries vertical: MSMEs get workflow automation (confirmed edits), analytics (exact totals) and decision support         | `src/engine/designer.js`, `src/engine/executors/`, `src/writes/`, `src/presets/`                                                 | `tests/integration/rubric-scenarios.test.js`, `tests/unit/designer.test.js`, `tests/unit/presets.test.js`                                                                  |
| Context-aware, intelligent logic | Types, personal data, relations and shapes found from the data; tools designed from goals + shapes, each with a reason      | `src/engine/profile.js`, `types.js`, `pii.js`, `shapes.js`, `tables.js`, `relations.js`, `src/ai/plan.js`, `src/ai/configure.js` | `tests/unit/profile.test.js`, `tests/unit/shapes.test.js`, `tests/unit/relations.test.js`, `tests/unit/pii.test.js`, `tests/ai/plan.test.js`, `tests/ai/configure.test.js` |
| Code quality                     | Modules by concern, zod at boundaries, typed errors, JSDoc, eslint + prettier in CI                                         | `src/errors.js`, `src/config.js`, `eslint.config.js`, `.github/workflows/ci.yml`                                                 | `npm run lint`, `npm run format:check`, `tests/unit/errors.test.js`, `tests/unit/config.test.js`                                                                           |
| Security                         | OAuth 2.1 + PKCE, HMAC-stored keys, per-request scope, masking, bound SQL, SSRF guard, CSP, rate limits, hash-chained audit | `src/oauth/`, `src/access/`, `src/security.js`, `src/engine/sql.js`, `src/engine/fields.js`                                      | `tests/security/`, `tests/oauth/`, `tests/writes/`, `tests/unit/audit.test.js`, `tests/unit/keys.test.js`                                                                  |
| Efficiency                       | DuckDB per server, 8 MiB chunked uploads, capped answers, no framework or build step, page-weight budget                    | `src/engine/duckdb.js`, `src/store/uploads.js`, `src/engine/envelope.js`, `public/`                                              | `tests/engine/duckdb.test.js`, `tests/integration/uploads.test.js`, `tests/unit/envelope.test.js`, `tests/frontend/pages.test.js`                                          |
| Testing                          | 84 test files: unit, integration, real MCP client sessions, full OAuth flows, security and frontend; coverage thresholds    | `tests/helpers/`                                                                                                                 | `npm test`, `npm run test:coverage` (see [TESTING_AND_DEMO.md](TESTING_AND_DEMO.md))                                                                                       |
| Accessibility                    | WCAG 2.2 AA: contrast checked by a test, labels, heading order, skip links, live regions, keyboard flows, reduced motion    | `public/*.html`, `public/css/`, `public/js/`                                                                                     | `tests/frontend/contrast.test.js`, `tests/frontend/pages.test.js`, `tests/frontend/media.test.js`; axe-core: 0 violations ([report](accessibility/AXE_REPORT.md))          |
| Google services                  | Gemini for plans and plain-English settings (profile only); Firebase Authentication for guest and Google sign-in            | `src/ai/gemini.js`, `src/ai/plan.js`, `src/auth/firebase.js`                                                                     | `tests/ai/gemini.test.js`, `tests/ai/plan.test.js`, `tests/unit/auth.test.js`                                                                                              |
| Working, deployed app            | Live on Render with a disk and Neon PostgreSQL; read-only smoke test of 11 checks                                           | `render.yaml`, `Dockerfile`, `scripts/smoke.mjs`, `src/store/postgres.js`                                                        | `npm run smoke -- https://promtwars-abc-nmiet.onrender.com`, `tests/unit/control-plane.test.js`, `tests/unit/persist.test.js`                                              |
| No login wall                    | Website demos need no account; the workspace starts an anonymous guest session on first use                                 | `src/auth/require-user.js`, `src/routes/demos.js`                                                                                | `tests/integration/public.test.js`, `tests/frontend/pages.test.js`                                                                                                         |
| Synthetic data                   | Seeded generator for three businesses, plus the bakery examples                                                             | `scripts/generate-presets.js`, `src/presets/`, `examples/`                                                                       | `tests/unit/presets.test.js`, `tests/integration/rubric-scenarios.test.js`                                                                                                 |
| Observability                    | Redacted JSON logs with milestones (server created, upload complete, configure proposal)                                    | `src/logger.js`                                                                                                                  | `tests/unit/logger.test.js`, `tests/integration/logs.test.js`                                                                                                              |

## 7. Assumptions

- Business data arrives as files (CSV, JSON, Markdown, text). Live database and API connectors
  are on the roadmap.
- AI apps support MCP with OAuth or custom headers, and reach the server over public HTTPS.
- One service instance holds a server's tables on its disk. PostgreSQL keeps settings, members,
  keys and audit across restarts, but never table rows.
