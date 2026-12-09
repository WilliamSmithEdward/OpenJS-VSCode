// Integration tests: a real VS Code, this extension in development mode, and a
// throwaway copy of the fixture project. Run with `npm run test:integration`.
import { defineConfig } from '@vscode/test-cli';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

const cache = new URL('./.vscode-test/', import.meta.url);
mkdirSync(cache, { recursive: true });

// Every run starts from the fixture as committed so tests may edit and create files freely.
const workspace = new URL('integration-workspace/', cache);
rmSync(workspace, { recursive: true, force: true });
cpSync(new URL('./fixtures/workspace/', import.meta.url), workspace, { recursive: true });

export default defineConfig({
  label: 'integration',
  files: 'out/test/**/*.test.js',
  workspaceFolder: fileURLToPath(workspace),
  version: 'stable',
  mocha: {
    ui: 'tdd',
    timeout: 30000,
  },
  launchArgs: [
    '--disable-extensions',
    '--user-data-dir', fileURLToPath(new URL('user-data/', cache)),
  ],
});
