import { scopeForRole } from '../auth/roles.js';
import { mcpUrls } from '../store/blueprint.js';
import { serverSlug } from './names.js';

/** Stands in for a person's own access key in every snippet; real keys never appear. */
export const KEY_PLACEHOLDER = '<YOUR_ACCESS_KEY>';

const ACCESS = Object.freeze({
  staff: 'read only',
  editor: 'read, and propose changes that a person confirms',
});

const LOCAL_HOST = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//;

const step = (title, detail) => ({ title, detail });
const snippet = (label, language, code) => ({ label, language, code });

/**
 * One client card: how a non-technical person connects this AI app, step by step, plus
 * optional snippets. `media.slot` names the walkthrough video the website shows for it.
 */
const client = (id, fields) => ({ id, ...fields, media: { slot: `connect-${id}` } });

function cloudNote(url) {
  return LOCAL_HOST.test(`${url}/`)
    ? 'This app connects from the internet, so it needs AgentCraft’s public https address. It can’t reach a server running on your own computer.'
    : null;
}

function chatgpt({ url, name }) {
  return client('chatgpt', {
    name: 'ChatGPT',
    signIn: 'oauth',
    bestFor: 'Your team asking questions in ChatGPT on the web or phone',
    steps: [
      step(
        'Open connector settings',
        'In ChatGPT, open Settings, then Apps & Connectors. If there is no option to create one, turn on Developer mode under Advanced.',
      ),
      step('Add this server', `Choose Create, name it “${name}” and paste this address: ${url}`),
      step(
        'Choose OAuth sign-in',
        'Set Authentication to OAuth. ChatGPT finds the rest by itself.',
      ),
      step(
        'Sign in with Google',
        'ChatGPT opens the AgentCraft sign-in page. Use the Google account the owner added, check what the app may do, and approve.',
      ),
      step(
        'Ask a first question',
        'In a new chat, turn on the connector and ask: “What can you help me with?”',
      ),
    ],
    snippets: [],
    note: cloudNote(url),
  });
}

function desktop({ url, name }) {
  return client('desktop', {
    name: 'Desktop AI apps with custom connectors',
    signIn: 'oauth',
    bestFor: 'People who use an AI app on their computer',
    steps: [
      step(
        'Open connectors',
        'In the app’s settings, find Connectors and choose Add custom connector.',
      ),
      step('Paste the address', `Name it “${name}” and paste: ${url}`),
      step(
        'Connect and sign in',
        'Choose Connect. Sign in with Google on the AgentCraft page and approve the access shown.',
      ),
      step('Try it', 'Start a conversation and ask: “What can you help me with?”'),
    ],
    snippets: [],
    note: cloudNote(url),
  });
}

function geminiCli({ url, slug }) {
  return client('gemini-cli', {
    name: 'Gemini CLI',
    signIn: 'oauth',
    bestFor: 'Team members comfortable with a terminal',
    steps: [
      step('Install Gemini CLI', 'If it isn’t installed yet, follow the Gemini CLI install guide.'),
      step('Add this server', 'Run the first command below in a terminal.'),
      step(
        'Sign in',
        `Start gemini, type /mcp auth ${slug} and sign in with Google in the browser window that opens.`,
      ),
      step(
        'Ask a question',
        'Ask a question about your data; Gemini CLI calls the tools it needs.',
      ),
    ],
    snippets: [
      snippet(
        'Add with sign-in (recommended)',
        'shell',
        `gemini mcp add --transport http ${slug} ${url}`,
      ),
      snippet(
        'Or add with your personal access key',
        'shell',
        `gemini mcp add --transport http --header "Authorization: Bearer ${KEY_PLACEHOLDER}" ${slug} ${url}`,
      ),
    ],
    note: null,
  });
}

function vscode({ url, slug }) {
  const withSignIn = { servers: { [slug]: { type: 'http', url } } };
  const withKey = {
    inputs: [
      {
        type: 'promptString',
        id: 'agentcraft-key',
        description: 'AgentCraft access key',
        password: true,
      },
    ],
    servers: {
      [slug]: {
        type: 'http',
        url,
        headers: { Authorization: 'Bearer ${input:agentcraft-key}' },
      },
    },
  };
  return client('vscode', {
    name: 'VS Code',
    signIn: 'oauth',
    bestFor: 'People who work in VS Code and its chat',
    steps: [
      step('Create the settings file', 'In your project, create .vscode/mcp.json.'),
      step(
        'Paste the settings',
        'Paste the first snippet below and save. Choose Start above the server name.',
      ),
      step(
        'Sign in',
        'VS Code asks you to sign in. Use Google on the AgentCraft page and approve.',
      ),
      step('Use it in chat', 'Open Chat in agent mode; the server’s tools are now available.'),
    ],
    snippets: [
      snippet(
        '.vscode/mcp.json with sign-in (recommended)',
        'json',
        JSON.stringify(withSignIn, null, 2),
      ),
      snippet(
        '.vscode/mcp.json with an access key (VS Code asks for it and stores it safely, never in the file)',
        'json',
        JSON.stringify(withKey, null, 2),
      ),
    ],
    note: null,
  });
}

function geminiApi({ url }) {
  const code = `// npm install @google/genai @modelcontextprotocol/sdk
// Set GEMINI_API_KEY and AGENTCRAFT_ACCESS_KEY as environment variables; never paste keys into code.
import { GoogleGenAI, mcpToTool } from '@google/genai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'my-business-app', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL('${url}'), {
    requestInit: { headers: { Authorization: \`Bearer \${process.env.AGENTCRAFT_ACCESS_KEY}\` } },
  }),
);

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const response = await ai.models.generateContent({
  model: 'gemini-flash-latest',
  contents: 'What can you help me with?',
  config: { tools: [mcpToTool(client)] },
});
console.log(response.text);
await client.close();`;
  return client('gemini-api', {
    name: 'Gemini API (Node.js)',
    signIn: 'key',
    bestFor: 'A developer building your own app or automation',
    steps: [
      step(
        'Create a personal access key',
        'In AgentCraft, open Keys and create one. It is shown once: copy it.',
      ),
      step(
        'Store it safely',
        'Put it in an environment variable named AGENTCRAFT_ACCESS_KEY, never in code.',
      ),
      step('Run the example', 'Install the two packages and run the snippet below.'),
    ],
    snippets: [snippet('Node.js example', 'javascript', code)],
    note: null,
  });
}

function inspector({ url }) {
  return client('mcp-inspector', {
    name: 'MCP Inspector',
    signIn: 'oauth',
    bestFor: 'Checking the server works, before you share it',
    steps: [
      step('Start it', 'Run the command below; it opens in your browser.'),
      step('Connect', `Choose Streamable HTTP, paste ${url} and choose Connect.`),
      step('Sign in', 'Follow the sign-in prompt and approve on the AgentCraft page.'),
      step('Look around', 'Open Tools, list them and run about_server.'),
    ],
    snippets: [snippet('Start MCP Inspector', 'shell', 'npx @modelcontextprotocol/inspector')],
    note: null,
  });
}

/**
 * The connection kit for one person on one server: a walkthrough card per AI app (steps a
 * non-technical person can follow, optional snippets, a media slot for a walkthrough video).
 * Snippets carry only the server address and `<YOUR_ACCESS_KEY>`, never a real secret.
 * @param {object} server
 * @param {{ baseUrl: string, role: 'owner' | 'editor' | 'staff' }} options
 * @returns {object}
 */
export function connectKit(server, { baseUrl, role }) {
  const { url, publicUrl } = mcpUrls(server, baseUrl);
  const context = { url, name: server.name, slug: serverSlug(server.name) };
  return {
    server: { id: server.id, name: server.name, mode: server.mode },
    access: ACCESS[scopeForRole(role)],
    url,
    placeholder: KEY_PLACEHOLDER,
    clients: [chatgpt, desktop, geminiCli, vscode, geminiApi, inspector].map((make) =>
      make(context),
    ),
    publicAccess: publicUrl
      ? {
          url: publicUrl,
          detail:
            'Anyone can paste this address into an AI app without signing in. It offers only the public tools, read only.',
        }
      : null,
    note: 'App menus change from time to time. If a step looks different, follow the app’s current help pages.',
  };
}
