import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Index } from './index';
import { buildOpenJsTools, MCP_ENDPOINT_PATH, McpServer, type McpToolHost } from './mcp';
import { openDoc, Service, type Doc } from './service';
import { normalizeModulePath } from './tsconfig';

function createFixtureHost(files: Record<string, string>, options?: { target?: string }): McpToolHost {
  const index = new Index();
  if (options?.target) {
    index.tsconfig = { target: options.target, paths: { '@/*': ['src/*'] } };
  }
  const service = new Service(index);
  const docs = new Map<string, Doc>();
  const pathToUri = new Map<string, string>();

  for (const [relPath, src] of Object.entries(files)) {
    const uri = `file:///workspace/${relPath}`;
    const doc = openDoc(uri, src, relPath, normalizeModulePath(relPath));
    index.set(doc.info);
    docs.set(uri, doc);
    pathToUri.set(relPath, uri);
  }

  return {
    index,
    service,
    ready: () => Promise.resolve(),
    workspaceFolders: () => ['/workspace'],
    counts: () => ({
      files: index.files.size,
      symbols: index.symbolCount,
      stubFiles: 0,
      stubSymbols: 0,
    }),
    isStub: () => false,
    resolveFileUri: (filePath: string) => {
      const cleaned = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
      return pathToUri.get(cleaned) ?? (docs.has(filePath) ? filePath : undefined);
    },
    displayPath: (uri: string) => index.files.get(uri)?.relPath ?? uri,
    docAt: async (uri: string) => docs.get(uri),
    textAt: async (uri: string) => {
      const d = docs.get(uri);
      return d ? { src: d.src } : undefined;
    },
    candidateUris: (word: string) =>
      [...docs.entries()].filter(([, d]) => d.src.includes(word)).map(([u]) => u),
    targetVersion: () => options?.target,
    stimulusControllerRefs: () => [],
    stimulusActionRefs: () => [],
    stimulusTargetRefs: () => [],
    envKeyNames: () => [{ name: 'API_URL', source: '.env.example' }],
  };
}

interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function httpRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method, path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe('McpServer & OpenJS MCP tools', () => {
  let activeServer: McpServer | undefined;

  afterEach(() => {
    activeServer?.dispose();
    activeServer = undefined;
  });

  const sampleFiles: Record<string, string> = {
    'src/base.ts': [
      'export interface Greeter {',
      '  greet(name: string): string;',
      '}',
      '',
      '/** Base greeting implementation. */',
      'export class BaseGreeter implements Greeter {',
      '  greet(name: string): string {',
      '    return `Hello, ${name}`;',
      '  }',
      '}',
    ].join('\n'),
    'src/app.ts': [
      "import { BaseGreeter } from './base';",
      "import { unusedHelper } from './unused';",
      '',
      'export class LoudGreeter extends BaseGreeter {',
      '  override greet(name: string): string {',
      '    return super.greet(name).toUpperCase();',
      '  }',
      '}',
      '',
      '/** Runs the greeter. */',
      'export function run(target: string): string {',
      '  const g = new LoudGreeter();',
      '  return g.greet(target);',
      '}',
    ].join('\n'),
    'src/unused.ts': 'export function unusedHelper(): number { return 42; }\n',
    'src/app.test.ts': [
      "import { describe, it, expect } from 'vitest';",
      "import { run } from './app';",
      '',
      "describe('run', () => {",
      "  it('greets loudly', () => {",
      "    expect(run('world')).toBe('HELLO, WORLD');",
      '  });',
      '});',
    ].join('\n'),
  };

  async function startFixtureServer(target?: string): Promise<{
    server: McpServer;
    rpc: (method: string, params?: unknown, sessionId?: string) => Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }>;
  }> {
    const host = createFixtureHost(sampleFiles, { target });
    const server = await McpServer.start({
      tools: buildOpenJsTools(host),
      version: '1.3.7',
    });
    activeServer = server;

    const rpc = async (method: string, params?: unknown, sessionId?: string) => {
      const headers: Record<string, string> = {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
      };
      if (sessionId) headers['Mcp-Session-Id'] = sessionId;
      const res = await httpRequest(
        server.port,
        'POST',
        MCP_ENDPOINT_PATH,
        headers,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      );
      return { status: res.status, headers: res.headers, json: res.body ? JSON.parse(res.body) : undefined };
    };

    return { server, rpc };
  }

  it('enforces loopback host, origin, bearer auth, HTTP methods, and sessions', async () => {
    const { server } = await startFixtureServer();

    // Missing auth -> 401
    const noAuth = await httpRequest(server.port, 'POST', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
    }, '{}');
    expect(noAuth.status).toBe(401);

    // Wrong host -> 403
    const badHost = await httpRequest(server.port, 'POST', MCP_ENDPOINT_PATH, {
      Host: 'evil.example:80',
      Authorization: `Bearer ${server.token}`,
    }, '{}');
    expect(badHost.status).toBe(403);

    // External origin -> 403
    const badOrigin = await httpRequest(server.port, 'POST', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
      Origin: 'https://evil.example',
      Authorization: `Bearer ${server.token}`,
    }, '{}');
    expect(badOrigin.status).toBe(403);

    // GET -> 405
    const getRes = await httpRequest(server.port, 'GET', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
      Authorization: `Bearer ${server.token}`,
    });
    expect(getRes.status).toBe(405);

    // Initialize creates session + negotiates latest protocol version + instructions
    const initRes = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    );
    expect(initRes.status).toBe(200);
    const sessionId = String(initRes.headers['mcp-session-id']);
    expect(sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(initRes.headers['mcp-protocol-version']).toBe('2025-11-25');
    const initJson = JSON.parse(initRes.body);
    expect(initJson.result.protocolVersion).toBe('2025-11-25');
    expect(initJson.result.serverInfo.name).toBe('openjs');
    expect(initJson.result.instructions).toContain('OpenJS');

    // Notification returns 202
    const notif = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Mcp-Session-Id': sessionId,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
    expect(notif.status).toBe(202);

    // DELETE ends session -> subsequent request with that session returns 404
    const del = await httpRequest(server.port, 'DELETE', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
      Authorization: `Bearer ${server.token}`,
      'Mcp-Session-Id': sessionId,
    });
    expect(del.status).toBe(204);

    const afterDel = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Mcp-Session-Id': sessionId,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    );
    expect(afterDel.status).toBe(404);
  });

  it('lists all 10 read-only tools with annotations and executes each end-to-end', async () => {
    const { rpc } = await startFixtureServer('ES2022');
    const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
    const sessionId = String(init.headers['mcp-session-id']);

    const list = await rpc('tools/list', {}, sessionId);
    const tools: Array<{ name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }> = list.json.result.tools;
    expect(tools).toHaveLength(10);
    for (const t of tools) {
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.annotations.destructiveHint).toBe(false);
    }

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await rpc('tools/call', { name, arguments: args }, sessionId);
      expect(res.status).toBe(200);
      expect(res.json.result.isError).toBeUndefined();
      expect(res.json.result.structuredContent).toBeDefined();
      return res.json.result.structuredContent as Record<string, any>;
    };

    // 1. workspace_summary
    const summary = await callTool('openjs_workspace_summary');
    expect(summary.counts.files).toBe(4);
    expect(summary.target).toBe('ES2022');
    expect(summary.envKeyCount).toBe(1);

    // 2. find_symbols (outline + workspace search)
    const outline = await callTool('openjs_find_symbols', { file: 'src/app.ts' });
    expect(outline.symbols.some((s: any) => s.name === 'LoudGreeter')).toBe(true);
    expect(outline.symbols.some((s: any) => s.name === 'run')).toBe(true);

    const search = await callTool('openjs_find_symbols', { query: 'Greeter' });
    expect(search.symbols.map((s: any) => s.name)).toContain('BaseGreeter');
    expect(search.symbols.map((s: any) => s.name)).toContain('LoudGreeter');

    // 3. symbol_info (by position and by name)
    const infoByPos = await callTool('openjs_symbol_info', { file: 'src/app.ts', line: 11, column: 18 });
    expect(infoByPos.signature).toContain('run');
    expect(infoByPos.summary).toContain('Runs the greeter');

    const infoByName = await callTool('openjs_symbol_info', { symbol: 'BaseGreeter' });
    expect(infoByName.kind).toBe('class');
    expect(infoByName.declaration.file).toBe('src/base.ts');

    // 4. find_definition (definition + override)
    const def = await callTool('openjs_find_definition', { file: 'src/app.ts', line: 4, column: 35 });
    expect(def.definitions.some((d: any) => d.file === 'src/base.ts' && d.name === 'BaseGreeter')).toBe(true);

    const overrideDef = await callTool('openjs_find_definition', { file: 'src/app.ts', line: 5, column: 13, kind: 'override' });
    expect(overrideDef.overrides.some((d: any) => d.file === 'src/base.ts' && d.name === 'greet')).toBe(true);

    // 5. find_references
    const refs = await callTool('openjs_find_references', { symbol: 'LoudGreeter', includeDeclaration: false });
    expect(refs.total).toBeGreaterThanOrEqual(1);
    expect(refs.references.some((r: any) => r.file === 'src/app.ts' && r.line === 12)).toBe(true);

    // 6. diagnostics (unused import in src/app.ts)
    const diags = await callTool('openjs_diagnostics', { file: 'src/app.ts' });
    expect(diags.diagnostics.some((d: any) => d.code === 'unused-import' && d.message.includes('unusedHelper'))).toBe(true);

    // 7. call_hierarchy
    const calls = await callTool('openjs_call_hierarchy', { symbol: 'run', direction: 'both' });
    expect(calls.incoming.some((c: any) => c.file === 'src/app.test.ts')).toBe(true);

    // 8. type_hierarchy
    const types = await callTool('openjs_type_hierarchy', { symbol: 'BaseGreeter', direction: 'both' });
    expect(types.supertypes.some((t: any) => t.name === 'Greeter')).toBe(true);
    expect(types.subtypes.some((t: any) => t.name === 'LoudGreeter')).toBe(true);

    // 9. module_graph
    const graph = await callTool('openjs_module_graph', { file: 'src/app.ts' });
    expect(graph.imports.some((i: any) => i.specifier === './base' && i.resolvedFile === 'src/base.ts')).toBe(true);
    expect(graph.dependants.some((d: any) => d.file === 'src/app.test.ts')).toBe(true);

    // 10. list_tests (single file + workspace)
    const fileTests = await callTool('openjs_list_tests', { file: 'src/app.test.ts' });
    expect(fileTests.isTestFile).toBe(true);
    expect(fileTests.companionFiles).toContain('src/app.ts');
    expect(fileTests.tests.map((t: any) => t.label)).toContain('greets loudly');

    const allTests = await callTool('openjs_list_tests');
    expect(allTests.testFiles).toBe(1);
    expect(allTests.total).toBe(2);
  });
});
