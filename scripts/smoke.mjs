/**
 * Smoke test for a running AgentCraft. Needs no secrets and changes nothing.
 *
 *   node scripts/smoke.mjs                                  (http://localhost:8080)
 *   node scripts/smoke.mjs https://agentcraft.onrender.com
 *
 * The first request is timed on its own: a sleeping free instance has to start first, and
 * that start (the cold start) is reported. Exit code 1 if any check fails.
 */

const DEMO = 'demo-exchange';
const FIRST_TIMEOUT_MS = 90_000;
const TIMEOUT_MS = 20_000;
const MCP_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  'Mcp-Protocol-Version': '2025-06-18',
};

/** @param {string | undefined} raw */
function baseUrlFrom(raw = 'http://localhost:8080') {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The URL must start with http:// or https://');
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

const base = baseUrlFrom(process.argv[2]);

/**
 * @param {string} path a path under the base URL, or a full URL
 * @param {{ method?: string, headers?: object, body?: unknown, timeoutMs?: number }} [options]
 */
async function call(path, { method = 'GET', headers = {}, body, timeoutMs = TIMEOUT_MS } = {}) {
  const started = performance.now();
  const res = await fetch(path.startsWith('http') ? path : `${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  return { res, text, ms: Math.round(performance.now() - started) };
}

/** Reads a JSON body, or the first `data:` line of a streamed MCP answer. */
function jsonOf(text) {
  const data = text.split('\n').find((line) => line.startsWith('data:'));
  return JSON.parse(data ? data.slice(5) : text);
}

/** @param {boolean} condition @param {string} message */
function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const rpc = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const found = { resourceMetadata: null, authServer: null };

const checks = [
  [
    'health (first request, includes any cold start)',
    async () => {
      const { res, text, ms } = await call('/healthz', { timeoutMs: FIRST_TIMEOUT_MS });
      expect(res.status === 200, `status ${res.status}`);
      expect(jsonOf(text).status === 'ok', 'status is not ok');
      return `${ms} ms`;
    },
  ],
  [
    'home page with a strict content security policy',
    async () => {
      const { res } = await call('/');
      expect(res.status === 200, `status ${res.status}`);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(/script-src 'self'/.test(csp), 'script-src is missing');
      expect(!csp.includes('unsafe-inline'), 'the CSP allows inline code');
    },
  ],
  [
    'site icon is served (no missing-favicon error in the browser console)',
    async () => {
      const { res } = await call('/favicon.svg');
      expect(res.status === 200, `status ${res.status}`);
      expect(/svg/.test(res.headers.get('content-type') ?? ''), 'not an SVG');
    },
  ],
  [
    'browser config names its public base URL',
    async () => {
      const { res, text } = await call('/api/config');
      expect(res.status === 200, `status ${res.status}`);
      const config = jsonOf(text);
      expect(config.publicBaseUrl === base, `PUBLIC_BASE_URL is ${config.publicBaseUrl}`);
      return config.firebase ? 'Google sign-in configured' : 'Google sign-in NOT configured';
    },
  ],
  [
    `demo servers include ${DEMO}`,
    async () => {
      const { res, text } = await call('/api/demos');
      expect(res.status === 200, `status ${res.status}`);
      const demos = jsonOf(text).demos;
      expect(
        demos.some((d) => d.id === DEMO),
        'demo missing',
      );
      return `${demos.length} demos`;
    },
  ],
  [
    'public MCP URL lists tools without sign-in',
    async () => {
      const { res, text } = await call(`/mcp/${DEMO}/public`, {
        method: 'POST',
        headers: MCP_HEADERS,
        body: rpc(1, 'tools/list'),
      });
      expect(res.status === 200, `status ${res.status}`);
      const tools = jsonOf(text).result.tools.map((t) => t.name);
      expect(tools.includes('about_server'), 'about_server missing');
      return `${tools.length} tools`;
    },
  ],
  [
    'public tool call answers',
    async () => {
      const { res, text } = await call(`/mcp/${DEMO}/public`, {
        method: 'POST',
        headers: MCP_HEADERS,
        body: rpc(2, 'tools/call', { name: 'about_server', arguments: {} }),
      });
      expect(res.status === 200, `status ${res.status}`);
      const { result } = jsonOf(text);
      expect(result && !result.isError, 'the tool returned an error');
    },
  ],
  [
    'private MCP URL asks for sign-in (401 + WWW-Authenticate)',
    async () => {
      const { res } = await call(`/mcp/${DEMO}`, {
        method: 'POST',
        headers: MCP_HEADERS,
        body: rpc(3, 'tools/list'),
      });
      expect(res.status === 401, `status ${res.status}`);
      const challenge = res.headers.get('www-authenticate') ?? '';
      found.resourceMetadata = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? null;
      expect(found.resourceMetadata, 'no resource_metadata in the challenge');
    },
  ],
  [
    'protected resource metadata uses the public base URL',
    async () => {
      expect(found.resourceMetadata, 'skipped: no challenge');
      expect(
        found.resourceMetadata.startsWith(`${base}/`),
        `points at ${new URL(found.resourceMetadata).origin}; set PUBLIC_BASE_URL`,
      );
      const { res, text } = await call(found.resourceMetadata);
      expect(res.status === 200, `status ${res.status}`);
      const metadata = jsonOf(text);
      expect(metadata.resource === `${base}/mcp/${DEMO}`, 'resource does not match');
      found.authServer = metadata.authorization_servers?.[0] ?? null;
    },
  ],
  [
    'authorization server metadata',
    async () => {
      expect(found.authServer, 'skipped: no authorization server');
      const { pathname } = new URL(found.authServer);
      const { res, text } = await call(`/.well-known/oauth-authorization-server${pathname}`);
      expect(res.status === 200, `status ${res.status}`);
      const metadata = jsonOf(text);
      expect(metadata.issuer === found.authServer, 'issuer does not match');
      expect(metadata.code_challenge_methods_supported?.includes('S256'), 'no PKCE S256');
    },
  ],
  [
    'plan from a business description',
    async () => {
      const { res, text } = await call('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { description: 'We run a small bakery and want staff to check stock and orders.' },
      });
      expect(res.status === 200, `status ${res.status}`);
      const plan = jsonOf(text);
      expect(plan.suggestedName && plan.goals.length > 0, 'the plan is incomplete');
      return `source: ${plan.source}`;
    },
  ],
];

console.log(`Smoke test: ${base}`);
const startedAt = performance.now();
let failed = 0;
for (const [name, run] of checks) {
  try {
    const note = await run();
    console.log(`PASS  ${name}${note ? ` (${note})` : ''}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
}
const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
console.log(
  failed
    ? `${failed} of ${checks.length} checks failed (${seconds} s)`
    : `All ${checks.length} checks passed in ${seconds} s`,
);
process.exitCode = failed ? 1 : 0;
