# AgentCraft

**MCP servers for small businesses, no code.** Describe your business, attach your spreadsheets
and documents, and get a secure MCP server link that ChatGPT, Gemini CLI, VS Code and desktop AI
apps can use. You decide who sees what.

**Live app:** _to be added after deployment_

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
   also works.
2. **AgentCraft builds the server.** It reads the tables and designs up to 20 business tools,
   each with a reason, such as `search_orders` or `inactive_customers`. Phone numbers, emails,
   PAN, GSTIN, Aadhaar-like and card numbers are found and masked.
3. **Connect.** The owner gets one MCP server link and, if needed, an access key: a password for
   one AI app. The page also gives step-by-step setup for ChatGPT, Gemini CLI, VS Code and desktop
   AI apps.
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
- **Deterministic answers.** Totals, filters and lists run in AgentCraft's own engine: enum-limited
  arguments, at most 50 rows and 32 KB per answer, and BM25 search for documents. There is no
  generic SQL tool, and tools make no outbound HTTP calls.
- **Gemini where it helps, never where it must be exact.** Gemini (`gemini-2.5-flash-lite`, JSON
  schema output, 8-second timeout) turns a plain-English description into a setup plan, and a
  plain-English request into a proposed settings change. It sees only a profile (field names,
  types, counts), never rows. Its output is cleaned and validated, and rule-based templates take
  over if it is slow or unavailable.
- **Access model.**
  - People sign in with Firebase (Google, or a one-click guest account).
  - AI apps sign in through OAuth 2.1 with PKCE, or use a personal `ack_` access key that is stored
    only as a keyed hash.
  - Every credential is bound to one server.
  - The effective scope is re-checked on every request (public < staff < editor). Removing a person
    ends their access at once.
- **Human in the loop.** AI apps can only _propose_ changes. A person confirms each change within
  10 minutes and can undo it for 24 hours. Every answer and change is written to a SHA-256
  hash-chained audit log.

## 6. Tech stack

| Layer      | Choice                                                                  |
| ---------- | ----------------------------------------------------------------------- |
| Runtime    | Node.js 24, ES modules                                                  |
| HTTP       | Express 5, Helmet (strict CSP), express-rate-limit                      |
| MCP        | Official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `node`) |
| Validation | zod 4                                                                   |
| AI         | Google Gemini via `@google/genai`                                       |
| Identity   | Firebase Authentication (Google + anonymous), `firebase-admin`          |
| Frontend   | Plain HTML, CSS and ES modules; no framework, no build step             |
| Media      | Optional images and captioned videos from Cloudinary                    |
| Tests      | `node:test`, supertest, the MCP client SDK for end-to-end MCP tests     |
| Hosting    | Docker image for Google Cloud Run (`scripts/deploy.sh`) or Render       |

## 7. How it works

```
Owner's files ──► ingest (CSV / JSON / MD / TXT, size limits)
                 └► profile (types, keys, personal data) ──► design tools from goals
                                                              └► blueprint + masking rules
AI app ──► /mcp/:serverId ──► OAuth token or access key ──► role check ──► tool ──► masked answer
                                                                       └► audit log
```

- **Website (`/`):** explains MCP in plain words and shows a diagram with a live answer from a
  sample airline's MCP server. It also has an owner roadmap, a plan suggester and live demos.
- **Workspace (`/app.html`):** one composer. Describe and attach files to create an MCP server.
  With a server open, type a change request.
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
- **Sample businesses**, rebuilt at start-up, are fictional:
  - SkyRoute Airways
  - Glow & Co. (D2C skincare)
  - Demo Exchange Data

### Project layout

```
src/
  ai/         Gemini client, plan and configure assistants, output cleaning
  access/     keys, scopes, masking, audit log, rate limits
  auth/       Firebase verification, server roles
  engine/     profiler, tool designer, executors, personal-data and injection detection
  ingest/     CSV, JSON and document parsing with limits
  mcp/        per-request MCP server, instructions, HTTP route
  oauth/      OAuth 2.1 authorization server (PKCE, client metadata, SSRF guard)
  publish/    connection kit per AI app, MCP registry entry
  routes/     REST API for the website and workspace
  writes/     propose / confirm / undo changes
public/       website, workspace, CSS and browser modules
tests/        unit, integration, MCP, OAuth, security and frontend tests
```

## 8. Run locally

Requires Node.js 24 or newer.

```sh
npm ci
cp .env.example .env      # then fill in the values below
npm start                 # http://localhost:8080
```

| Variable          | Needed for                              | Notes                                                                                              |
| ----------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `KEY_PEPPER`      | access keys and OAuth tokens            | 32+ random bytes: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `FIREBASE_*`      | sign-in                                 | Firebase web app config; enable the Google and Anonymous providers                                 |
| `GEMINI_API_KEY`  | AI plans and change requests (optional) | Without it, rule-based templates are used                                                          |
| `PUBLIC_BASE_URL` | links shown to AI apps                  | Your public https URL when deployed                                                                |

Checks:

```sh
npm test               # all tests
npm run test:coverage  # with line, function and branch thresholds
npm run lint
npm run format:check
npm run smoke -- http://localhost:8080   # end-to-end checks against a running server
```

### Deploy

- **Cloud Run:** first store `GEMINI_API_KEY` and `KEY_PEPPER` in Secret Manager. Then export the
  public settings and run `sh scripts/deploy.sh`.
- **Render:** `render.yaml` describes a Docker web service with a health check on `/healthz`. Set
  the secret values in the dashboard.
- **Firebase:** add the deployed domain to Authentication → Settings → Authorized domains.
- **One instance only:** servers and keys live in memory.

## 9. Security, testing and accessibility

- **Security:**
  - Strict Content-Security-Policy, with no inline scripts or styles.
  - Pages never write HTML strings; there is a test for this.
  - Rate limits per person and per IP.
  - Input size limits on every route.
  - An SSRF guard on OAuth client-metadata fetches, the only requests sent to an address a user
    supplies.
  - Keys and tokens are stored only as keyed hashes.
  - Prompt-injection text in data is flagged and returned as data.
  - See [SECURITY.md](SECURITY.md) for the threat model and the tests behind each control.
- **Testing:** about 390 tests:
  - unit tests (engine, ingest, masking)
  - REST integration tests
  - full OAuth flows
  - real MCP client sessions
  - security headers and invalid input
  - frontend modules and static page checks (labels, heading order, contrast, size budget)
- **Accessibility:** WCAG 2.2 AA:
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

## 10. Assumptions and limitations

- **In-memory storage.** Servers, keys and connections live in memory for 24 hours after last use
  and are lost on restart; the samples are rebuilt at start-up. This is why the service runs as a
  single instance.
- **Accepted inputs:**
  - Tables: up to 5 per server, each up to 2 MB, 20,000 rows and 60 columns.
  - Documents: up to 10, each up to 200 KB.
  - No live database or API connections yet.
- **Guests** keep two servers each and can't be added as members; membership uses verified email.
- **AI apps** must support MCP with OAuth or custom headers. Hosted apps need the public https
  address, not `localhost`.
- **Roadmap:**
  - Firestore persistence.
  - Re-upload with a schema diff.
  - Google Sheets sync.
  - An Android companion app for one-tap approval of AI-proposed changes.
  - On-chain anchoring of the audit log.

## 11. Live link

**Live app:** _to be added after deployment_. The sample businesses on the home page answer
without sign-in.
