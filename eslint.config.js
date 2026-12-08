import js from '@eslint/js';

const shared = {
  console: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  fetch: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  structuredClone: 'readonly',
  queueMicrotask: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  performance: 'readonly',
  crypto: 'readonly',
};

const nodeGlobals = {
  ...shared,
  process: 'readonly',
  Buffer: 'readonly',
  setImmediate: 'readonly',
  clearImmediate: 'readonly',
};

const browserGlobals = {
  ...shared,
  window: 'readonly',
  document: 'readonly',
  location: 'readonly',
  navigator: 'readonly',
  history: 'readonly',
  sessionStorage: 'readonly',
  HTMLElement: 'readonly',
  Event: 'readonly',
  CustomEvent: 'readonly',
  FormData: 'readonly',
  FileReader: 'readonly',
  IntersectionObserver: 'readonly',
};

export default [
  { ignores: ['node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: nodeGlobals },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-console': 'error',
      'object-shorthand': 'error',
      // Readability and safety: one style for control flow, no silent coercions or shadowing.
      curly: ['error', 'multi-line'],
      'array-callback-return': 'error',
      'consistent-return': 'error',
      'default-param-last': 'error',
      'dot-notation': 'error',
      'no-else-return': 'error',
      'no-implicit-coercion': 'error',
      'no-lonely-if': 'error',
      'no-param-reassign': 'error',
      'no-return-await': 'error',
      'no-shadow': 'error',
      'no-unneeded-ternary': 'error',
      'no-unused-expressions': 'error',
      'no-useless-concat': 'error',
      'no-useless-return': 'error',
      'prefer-arrow-callback': 'error',
      'prefer-template': 'error',
      // Size limits that keep functions reviewable.
      complexity: ['error', 20],
      'max-params': ['error', 5],
      'max-depth': ['error', 4],
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: { globals: browserGlobals },
  },
  {
    files: ['src/logger.js', 'scripts/**/*.js', 'scripts/**/*.mjs'],
    rules: { 'no-console': 'off' },
  },
];
