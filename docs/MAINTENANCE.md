# Maintenance guide

For whoever runs, updates or deploys AgentCraft after the hackathon.

## 1. Local setup

```sh
npm ci                  # Node.js 24 or newer
cp .env.example .env    # fill in the values you need; .env is git-ignored
npm start               # http://localhost:8080
npm run dev             # the same, restarting on file changes
```

Nothing in `.env` is required to try the product. Without keys, these fallbacks apply:

- sign-in is off,
- Gemini falls back to templates,
- tables live in memory,
- and the demo servers still work.

| Variable                                                     | Purpose                                                                                 | If missing                                      |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `KEY_PEPPER`                                                 | HMAC pepper for access keys and OAuth tokens (32+ bytes)                                | A random pepper: keys reset on every restart    |
| `FIREBASE_PROJECT_ID`, `_API_KEY`, `_AUTH_DOMAIN`, `_APP_ID` | Guest and Google sign-in                                                                | The workspace cannot sign in                    |
| `GEMINI_API_KEY`, `GEMINI_MODEL`                             | Plans and plain-English settings (`gemini-flash-lite-latest`)                           | Templates and rules answer                      |
| `GEMINI_BASE_URL`                                            | An HTTPS relay for Gemini calls, for hosts whose network Google refuses (see section 6) | Calls go to Google directly                     |
| `DATA_DIR`                                                   | DuckDB files and upload temp files on a disk                                            | Tables in memory, uploads in the OS temp dir    |
| `DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`                      | Engine memory and CPU                                                                   | `256MB` and `2`                                 |
| `DATABASE_URL`                                               | PostgreSQL control plane (for example Neon, `sslmode=require`)                          | Servers, keys and members in memory only        |
| `PUBLIC_BASE_URL`                                            | Links shown to AI apps                                                                  | `RENDER_EXTERNAL_URL` on Render, else localhost |

Never commit `.env`, `data/`, `*.duckdb` or uploaded datasets.

## 2. Everyday commands

| Command                           | What it does                                                             |
| --------------------------------- | ------------------------------------------------------------------------ |
| `npm test`                        | All tests, offline, 4 files at a time                                    |
| `npm run test:coverage`           | Tests with coverage thresholds (85 % lines and functions, 70 % branches) |
| `npm run lint`                    | ESLint over the repository                                               |
| `npm run format` / `format:check` | Prettier write / check                                                   |
| `npm run presets`                 | Regenerate the three synthetic businesses in `src/presets/`              |
| `npm run smoke -- <url>`          | 11 read-only end-to-end checks against a running deployment              |

CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test:coverage` on every push to
`main` and on pull requests.

## 3. Deploying

### Render (production)

- `render.yaml` describes the service:
  - one Docker web service (Starter plan, Singapore), one instance
  - a 10 GB disk at `/var/data`
  - the health check `/healthz`
  - `autoDeploy: false`
- **Secrets** are set in the dashboard, never in the file: `KEY_PEPPER`, `GEMINI_API_KEY`,
  `FIREBASE_*` and `DATABASE_URL`.
- **To release:**
  1. Push `main`.
  2. In Render, choose **Manual Deploy → Deploy latest commit**.
  3. Run `npm run smoke -- https://promtwars-abc-nmiet.onrender.com` and expect "All 11 checks
     passed".
- **Firebase:** add the service domain under Authentication → Settings → Authorized domains, and
  enable the Anonymous and Google providers.
- **Keep one instance.** A server's tables live on that instance's disk.

### PostgreSQL (Neon)

- Use the pooled connection string with `sslmode=require`. The `servers` table is created on first
  start.
- Only settings, profiles, members, key and token hashes and audit entries are stored there.
  Table rows never are.

### Other hosts

The Dockerfile runs anywhere that runs containers. `scripts/deploy.sh` deploys to Cloud Run,
which has no disk, so tables stay in memory.

## 4. Routine operations

| Task                       | How                                                                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Change the Gemini model    | Set `GEMINI_MODEL` and restart. Thinking is turned off only for 2.5 models. A wrong model name only causes template fallback. |
| Rotate `KEY_PEPPER`        | Set a new value and restart. All `ack_` keys and OAuth tokens stop working, and people create new ones or reconnect.          |
| Refresh the sample data    | `npm run presets`, then commit `src/presets/`. Tests check exact answers, so update them in the same change.                  |
| Remove a person everywhere | Remove them as a member. Their keys and OAuth connections stop at once, because scope is checked per request.                 |
| Check audit integrity      | `GET /api/servers/:id/audit` returns `chain.valid`. A broken chain names the first bad entry.                                 |
| Free disk space            | Servers expire 24 hours after last use; unfinished uploads are swept after one hour.                                          |

## 5. Logs

`src/logger.js` writes one JSON line per event to stdout, which Render's log viewer shows.

- **Milestones:**
  - `server listening`
  - `server created`
  - `upload started`, `upload complete`
  - `server build started`, `server built from uploads`
  - `configure proposal`
  - `library notice`
- **Request lines:** one per request, with method, path, status and duration.
- **Redaction:** bearer tokens, `ack_` keys, OAuth codes and tokens, API keys, database passwords
  and email addresses are removed before writing. Milestones carry ids and counts only.

## 6. Troubleshooting

| Symptom                                           | Likely cause and fix                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/plan` always says `source: "template"`      | `GEMINI_API_KEY` is missing or `GEMINI_MODEL` names a model the key cannot use. Set `GEMINI_MODEL=gemini-flash-lite-latest`.                                                                                                                                                                                                                              |
| `/healthz` shows `"reason":"FAILED_PRECONDITION"` | Google refuses calls from the host's network ("User location is not supported"), even with billing on. Set `GEMINI_BASE_URL` to an HTTPS relay on another network. The relay must accept `POST /v1beta/models/<model>:generateContent`, refuse any request without the deployment's own key, and forward the body to `generativelanguage.googleapis.com`. |
| A server card says the data is not available      | The DuckDB file is gone (no disk, or a free plan that slept). Upload the files again.                                                                                                                                                                                                                                                                     |
| An AI app says "app metadata is invalid"          | Its registration failed validation. Deploy the latest commit: unsupported grant types are now dropped rather than refused.                                                                                                                                                                                                                                |
| Hosted AI apps cannot reach the server            | They need the public https URL, not `localhost`. Check `PUBLIC_BASE_URL`.                                                                                                                                                                                                                                                                                 |
| The first request after idle is slow              | A cold start on a sleeping plan. Starter does not sleep.                                                                                                                                                                                                                                                                                                  |
| 429 responses                                     | Rate limits per person, address or credential (see [API_AND_MCP.md](API_AND_MCP.md#6-rate-limits)).                                                                                                                                                                                                                                                       |

## 7. Changing the code safely

- Keep every value in SQL a bound parameter. Take names only from the table profile.
- Tool descriptions come from templates. Never build them from uploaded or owner-written text.
- New REST bodies need a strict zod schema and a size limit.
- New personal-data kinds go in `src/engine/pii.js`, with a masking rule and tests in
  `tests/unit/pii.test.js`.
- The page-weight budget (`tests/frontend/pages.test.js`) fails the build if `public/` grows past
  250 KB.
- Run `npm run lint`, `npm run format:check` and `npm run test:coverage` before every push.
