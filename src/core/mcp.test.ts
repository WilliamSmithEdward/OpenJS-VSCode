import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Index } from './index';
import { buildOpenJsTools, MCP_ENDPOINT_PATH, McpServer, type McpDiagnosticConfig, type McpToolHost } from './mcp';
import { openDoc, Service, type Doc } from './service';
import { normalizeModulePath } from './tsconfig';

function createFixtureHost(
  files: Record<string, string>,
  options?: {
    target?: string;
    stubs?: Record<string, string>;
    diagnosticConfig?: (uri: string) => McpDiagnosticConfig;
  },
): McpToolHost {
  const index = new Index();
  if (options?.target) {
    index.tsconfig = { target: options.target, paths: { '@/*': ['src/*'] } };
  }
  const service = new Service(index);
  const docs = new Map<string, Doc>();
  const pathToUri = new Map<string, string>();
  const stubUris = new Set<string>();

  for (const [relPath, src] of Object.entries(options?.stubs ?? {})) {
    const uri = `file:///stubs/${relPath}`;
    const doc = openDoc(uri, src, relPath, '');
    index.set(doc.info);
    docs.set(uri, doc);
    stubUris.add(uri);
  }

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
      files: index.files.size - stubUris.size,
      symbols: index.symbolCount,
      stubFiles: stubUris.size,
      stubSymbols: 0,
    }),
    isStub: (uri: string) => stubUris.has(uri),
    resolveFileUri: (filePath: string) => {
      const cleaned = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
      return pathToUri.get(cleaned) ?? (docs.has(filePath) && !stubUris.has(filePath) ? filePath : undefined);
    },
    displayPath: (uri: string) => index.files.get(uri)?.relPath ?? uri,
    docAt: async (uri: string) => docs.get(uri),
    textAt: async (uri: string) => {
      const d = docs.get(uri);
      return d ? { src: d.src } : undefined;
    },
    candidateUris: (word: string) =>
      [...docs.entries()].filter(([u, d]) => !stubUris.has(u) && d.src.includes(word)).map(([u]) => u),
    targetVersion: () => options?.target,
    diagnosticConfig: options?.diagnosticConfig,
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

  it('lists all 12 read-only tools with annotations and executes each end-to-end', async () => {
    const { rpc } = await startFixtureServer('ES2022');
    const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
    const sessionId = String(init.headers['mcp-session-id']);

    const list = await rpc('tools/list', {}, sessionId);
    const tools: Array<{ name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }> = list.json.result.tools;
    expect(tools).toHaveLength(12);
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

    // 11. rename_preview (valid rename + collision warning)
    const rename = await callTool('openjs_rename_preview', { symbol: 'LoudGreeter', newName: 'ShoutingGreeter' });
    expect(rename.oldName).toBe('LoudGreeter');
    expect(rename.newName).toBe('ShoutingGreeter');
    expect(rename.totalEdits).toBeGreaterThanOrEqual(2);
    expect(rename.warnings).toEqual([]);

    const renameCollision = await callTool('openjs_rename_preview', { symbol: 'LoudGreeter', newName: 'run' });
    expect(renameCollision.warnings.length).toBeGreaterThan(0);

    // Invalid identifier rejected cleanly as tool error
    const badRename = await rpc('tools/call', {
      name: 'openjs_rename_preview',
      arguments: { symbol: 'LoudGreeter', newName: 'class' },
    }, sessionId);
    expect(badRename.json.result.isError).toBe(true);

    // 12. find_unused (detects unused-import in app.ts, plus ignoreTests surfaces test-only exports)
    const unusedRes = await callTool('openjs_find_unused');
    expect(unusedRes.localIssues.some((i: any) => i.code === 'unused-import' && i.file === 'src/app.ts')).toBe(true);

    // Exercise ignoreTests on a workspace with a test-only export
    const testOnlyHost = createFixtureHost({
      'src/index.ts': "import { prod } from './lib';\nexport const x = prod();\n",
      'src/lib.ts': 'export function prod() { return 1; }\nexport function onlyInTests() { return 2; }\n',
      'src/lib.test.ts': "import { onlyInTests } from './lib';\nonlyInTests();\n",
    });
    const findUnusedTool = buildOpenJsTools(testOnlyHost).find((t) => t.name === 'openjs_find_unused')!;
    const defUnused = (await findUnusedTool.invoke({ includeLocal: false }, new AbortController().signal)).structuredContent as any;
    expect(defUnused.unusedExports.some((e: any) => e.name === 'onlyInTests')).toBe(false);
    const strictUnused = (await findUnusedTool.invoke({ includeLocal: false, ignoreTests: true }, new AbortController().signal)).structuredContent as any;
    expect(strictUnused.unusedExports.some((e: any) => e.name === 'onlyInTests' && e.usedOnlyInTests === true)).toBe(true);
  });

  it('hardens batch size, protocol version structuredContent, line snapping, hierarchy depth, and cancellation', async () => {
    const { server, rpc } = await startFixtureServer('ES2022');

    // Batch cap (> 32 messages rejected with 400)
    const oversizedBatch = Array.from({ length: 33 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' }));
    const batchRes = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
      },
      JSON.stringify(oversizedBatch),
    );
    expect(batchRes.status).toBe(400);

    // Older protocol (2025-03-26) omits structuredContent while keeping content[0].text
    const oldInit = await rpc('initialize', { protocolVersion: '2025-03-26' });
    const oldSession = String(oldInit.headers['mcp-session-id']);
    const oldCall = await rpc('tools/call', { name: 'openjs_workspace_summary', arguments: {} }, oldSession);
    expect(oldCall.json.result.content[0].type).toBe('text');
    expect(oldCall.json.result.structuredContent).toBeUndefined();

    // Latest protocol (2025-11-25) includes structuredContent
    const newInit = await rpc('initialize', { protocolVersion: '2025-11-25' });
    const newSession = String(newInit.headers['mcp-session-id']);

    // Omitted column snaps to declaration on that line (`export function run(...)` on line 11)
    const snappedInfo = await rpc('tools/call', {
      name: 'openjs_symbol_info',
      arguments: { file: 'src/app.ts', line: 11 },
    }, newSession);
    expect(snappedInfo.json.result.isError).toBeUndefined();
    expect(snappedInfo.json.result.structuredContent.signature).toContain('run');

    // Type hierarchy supertypes report accurate hop depths (LoudGreeter -> BaseGreeter (1) -> Greeter (2))
    const depth1 = await rpc('tools/call', {
      name: 'openjs_type_hierarchy',
      arguments: { symbol: 'LoudGreeter', direction: 'supertypes', depth: 1 },
    }, newSession);
    expect(depth1.json.result.structuredContent.supertypes).toHaveLength(1);
    expect(depth1.json.result.structuredContent.supertypes[0]).toMatchObject({ name: 'BaseGreeter', depth: 1 });

    const depth2 = await rpc('tools/call', {
      name: 'openjs_type_hierarchy',
      arguments: { symbol: 'LoudGreeter', direction: 'supertypes', depth: 2 },
    }, newSession);
    expect(depth2.json.result.structuredContent.supertypes).toHaveLength(2);
    expect(depth2.json.result.structuredContent.supertypes[1]).toMatchObject({ name: 'Greeter', depth: 2 });

    // Pre-aborted AbortSignal short-circuits multi-file scans immediately
    const host = createFixtureHost(sampleFiles, { target: 'ES2022' });
    const tools = buildOpenJsTools(host);
    const diagTool = tools.find((t) => t.name === 'openjs_diagnostics')!;
    const ac = new AbortController();
    ac.abort();
    const cancelled = await diagTool.invoke({}, ac.signal);
    expect(cancelled.isError).toBe(true);
    expect(cancelled.text).toContain('cancelled');

    // Unsupported MCP-Protocol-Version header is rejected with 400
    const badProto = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'MCP-Protocol-Version': '1999-01-01',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    );
    expect(badProto.status).toBe(400);
  });

  it('handles barrel re-exports, includeStubs, diagnostic overrides, truncated fileCount, and ambiguous symbols', async () => {
    const files: Record<string, string> = {
      ...sampleFiles,
      'src/index.ts': [
        "export { BaseGreeter } from './base';",
        "export * from './app';",
      ].join('\n'),
      'src/consumer.ts': [
        "import { LoudGreeter } from './app';",
        'export const g2 = new LoudGreeter();',
      ].join('\n'),
    };
    const host = createFixtureHost(files, {
      target: 'ES2022',
      stubs: { 'global.d.ts': 'declare function globalStubHelper(): void;\n' },
      diagnosticConfig: (uri) => ({
        enabled: true,
        excluded: uri.endsWith('src/unused.ts'),
        problems: true,
        severity: { 'unused-import': 'error' },
      }),
    });
    const tools = new Map(buildOpenJsTools(host).map((t) => [t.name, t]));
    const signal = new AbortController().signal;

    // Barrel re-exports appear in both imports (outgoing) and dependants (incoming)
    const barrelGraph = await tools.get('openjs_module_graph')!.invoke({ file: 'src/index.ts' }, signal);
    const barrelData = barrelGraph.structuredContent as any;
    expect(barrelData.imports.some((i: any) => i.resolvedFile === 'src/base.ts' && i.reExportedNames.includes('BaseGreeter'))).toBe(true);
    expect(barrelData.imports.some((i: any) => i.resolvedFile === 'src/app.ts' && i.reExportedNames.includes('*'))).toBe(true);

    const appGraph = await tools.get('openjs_module_graph')!.invoke({ file: 'src/app.ts' }, signal);
    expect((appGraph.structuredContent as any).dependants.some((d: any) => d.file === 'src/index.ts')).toBe(true);

    // includeStubs: false hides stubs, includeStubs: true finds them
    const noStubs = await tools.get('openjs_find_symbols')!.invoke({ query: 'globalStubHelper', includeStubs: false }, signal);
    expect((noStubs.structuredContent as any).symbols).toHaveLength(0);
    const withStubs = await tools.get('openjs_find_symbols')!.invoke({ query: 'globalStubHelper', includeStubs: true }, signal);
    expect((withStubs.structuredContent as any).symbols.map((s: any) => s.name)).toContain('globalStubHelper');

    // Diagnostics honor severity overrides and file exclusions
    const appDiag = await tools.get('openjs_diagnostics')!.invoke({ file: 'src/app.ts' }, signal);
    expect((appDiag.structuredContent as any).diagnostics.some((d: any) => d.code === 'unused-import' && d.severity === 'error')).toBe(true);
    const excludedDiag = await tools.get('openjs_diagnostics')!.invoke({ file: 'src/unused.ts' }, signal);
    expect((excludedDiag.structuredContent as any).excluded).toBe(true);
    expect((excludedDiag.structuredContent as any).filesChecked).toBe(0);

    // Truncated rename preview still reports true fileCount across all affected files
    const truncRename = await tools.get('openjs_rename_preview')!.invoke({
      symbol: 'LoudGreeter',
      newName: 'QuietGreeter',
      limit: 1,
    }, signal);
    const truncData = truncRename.structuredContent as any;
    expect(truncData.truncated).toBe(true);
    expect(truncData.edits).toHaveLength(1);
    expect(truncData.fileCount).toBeGreaterThanOrEqual(2);

    // Ambiguous symbol query surfaces otherMatches for disambiguation
    const ambig = await tools.get('openjs_symbol_info')!.invoke({ symbol: 'greet' }, signal);
    expect((ambig.structuredContent as any).otherMatches.length).toBeGreaterThanOrEqual(1);
  });

  it('handles VS Code origins, CORS preflight, GET 405 without auth, 415/413, 202 client responses, and version-gated titles', async () => {
    const { server } = await startFixtureServer('ES2022');
    expect(server.listening).toBe(true);

    // GET /mcp without Authorization returns 405 (avoids OAuth retry loops)
    const getNoAuth = await httpRequest(server.port, 'GET', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
    });
    expect(getNoAuth.status).toBe(405);

    // OPTIONS CORS preflight with vscode-file origin succeeds without auth
    const optRes = await httpRequest(server.port, 'OPTIONS', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
      Origin: 'vscode-file://vscode-app',
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers['access-control-allow-origin']).toBe('vscode-file://vscode-app');

    // Non-JSON Content-Type rejected with 415
    const badCt = await httpRequest(server.port, 'POST', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
      Authorization: `bearer ${server.token}`,
      'Content-Type': 'text/plain',
    }, 'hello');
    expect(badCt.status).toBe(415);

    // Oversized Content-Length rejected with 413 + Connection: close
    const hugeRes = await httpRequest(server.port, 'POST', MCP_ENDPOINT_PATH, {
      Host: `127.0.0.1:${server.port}`,
      Authorization: `Bearer ${server.token}`,
      'Content-Type': 'application/json',
      'Content-Length': String(10 * 1024 * 1024),
    });
    expect(hugeRes.status).toBe(413);
    expect(hugeRes.headers.connection).toBe('close');

    // Trailing slash + lowercase bearer + future protocol negotiates latest supported (2025-11-25)
    const initFuture = await httpRequest(
      server.port,
      'POST',
      `${MCP_ENDPOINT_PATH}/`,
      {
        Host: '127.0.0.1',
        Origin: 'vscode-file://vscode-app',
        Authorization: `bearer ${server.token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-06-01' } }),
    );
    expect(initFuture.status).toBe(200);
    const futureBody = JSON.parse(initFuture.body);
    expect(futureBody.result.protocolVersion).toBe('2025-11-25');
    expect(futureBody.result.serverInfo.title).toBe('OpenJS');

    // Client-sent JSON-RPC response returns 202 Accepted
    const sid = String(initFuture.headers['mcp-session-id']);
    const clientReply = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Mcp-Session-Id': sid,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 9, result: {} }),
    );
    expect(clientReply.status).toBe(202);

    // Older protocol (2025-03-26) omits title in serverInfo and tools/list
    const initOld = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    );
    const oldSid = String(initOld.headers['mcp-session-id']);
    expect(JSON.parse(initOld.body).result.serverInfo.title).toBeUndefined();
    const oldTools = await httpRequest(
      server.port,
      'POST',
      MCP_ENDPOINT_PATH,
      {
        Host: `127.0.0.1:${server.port}`,
        Authorization: `Bearer ${server.token}`,
        'Mcp-Session-Id': oldSid,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    );
    expect(JSON.parse(oldTools.body).result.tools[0].title).toBeUndefined();
  });
});
