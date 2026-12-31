/**
 * Zero-dependency loopback Streamable HTTP MCP server and OpenJS code
 * intelligence tool suite (zero `vscode` imports).
 *
 * Implements MCP Streamable HTTP (2025-11-25, 2025-06-18, 2025-03-26,
 * 2024-11-05) over loopback `127.0.0.1` with per-session bearer-token auth,
 * strict Host and Origin validation, tool annotations, and structuredContent.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { check as runChecks, type ProblemSeverity } from './checks';
import { compileErrors } from './compile';
import type { Index } from './index';
import { fuzzyMatch, type Doc, type Service } from './service';
import { stimulusIdentifier } from './stimulus';
import type { Sym, SymKind } from './symbols';
import { companionPaths, discoverTests, isTestFilePath } from './testrunner';
import { findWorkspaceUnused } from './unused';
import { versionErrors } from './versions';

export const MCP_ENDPOINT_PATH = '/mcp';

const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 15_000;
const MAX_SESSIONS = 128;
const MAX_BATCH_SIZE = 32;
const MAX_IN_FLIGHT = 16;

const STRUCTURED_CONTENT_VERSIONS = new Set<string>(['2025-11-25', '2025-06-18']);
const VALID_SEVERITIES = new Set<ProblemSeverity>(['error', 'warning', 'information', 'hint']);
const VALID_IDENT_RE = /^[A-Za-z_$][\w$]*$/;
const RESERVED_WORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with',
  'yield', 'let', 'static', 'implements', 'interface', 'package', 'private',
  'protected', 'public', 'await',
]);

const SERVER_INSTRUCTIONS = [
  'OpenJS provides fast, AST- and type-indexed JavaScript/TypeScript code intelligence directly from the open VS Code workspace (including unsaved editor buffers).',
  'Prefer these read-only tools over text grep when finding definitions, cross-file references, symbol signatures/JSDoc, call/type hierarchies, module dependency graphs, diagnostics, or test suites.',
  'All line and column numbers are 1-based. File paths may be workspace-relative (e.g. "src/app.ts") or absolute paths inside the workspace.',
].join(' ');

export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolResult {
  text: string;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  invoke(args: Record<string, unknown>, signal: AbortSignal): Promise<McpToolResult>;
}

export interface McpServerOptions {
  tools: readonly McpToolDefinition[];
  version: string;
  log?: (line: string) => void;
}

export interface McpDiagnosticConfig {
  enabled: boolean;
  excluded: boolean;
  problems: boolean;
  severity: Record<string, string>;
  target?: string;
}

/** Adapter supplied by VS Code (or unit tests) to back the OpenJS MCP tools. */
export interface McpToolHost {
  readonly index: Index;
  readonly service: Service;
  ready(): Promise<void>;
  workspaceFolders(): string[];
  counts(): { files: number; symbols: number; stubFiles: number; stubSymbols: number };
  isStub(uri: string): boolean;
  /** Resolves a workspace-relative or absolute path inside the workspace to its URI, or undefined if outside/invalid. */
  resolveFileUri(filePath: string): string | undefined;
  /** Formats a URI as a workspace-relative path (or readable path for stubs). */
  displayPath(uri: string): string;
  docAt(uri: string): Promise<Doc | undefined>;
  textAt(uri: string): Promise<{ src: string } | undefined>;
  candidateUris(word: string): string[];
  targetVersion(uri?: string): string | undefined;
  diagnosticConfig?(uri: string): McpDiagnosticConfig;
  stimulusControllerRefs(controller: string): { uri: string; start: number; end: number }[];
  stimulusActionRefs(controller: string, method: string): { uri: string; start: number; end: number }[];
  stimulusTargetRefs(controller: string, targetName?: string): { uri: string; start: number; end: number }[];
  envKeyNames(): { name: string; source: string }[];
  packageEntryPaths?(): readonly string[];
}

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function tokensMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readJsonBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(err);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request body too large') as Error & { statusCode?: number };
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const body = Buffer.concat(chunks).toString('utf8');
      chunks.length = 0;
      resolve(body);
    });
    req.on('close', () => {
      if (!settled && !req.complete) {
        const err = new Error('Request body closed before completion') as Error & { statusCode?: number };
        err.statusCode = 400;
        fail(err);
      }
    });
    req.on('error', fail);
  });
}

export class McpServer {
  readonly port: number;
  readonly token: string;
  readonly url: string;
  private readonly server: http.Server;
  private readonly toolsByName: Map<string, McpToolDefinition>;
  private readonly toolListPayload: Array<{
    name: string;
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: McpToolAnnotations;
  }>;
  private readonly legacyToolListPayload: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: McpToolAnnotations;
  }>;
  private readonly version: string;
  private readonly log?: (line: string) => void;
  private readonly sessions = new Map<string, string>();
  private inFlight = 0;
  private disposed = false;

  get listening(): boolean {
    return !this.disposed && this.server.listening;
  }

  private constructor(
    server: http.Server,
    port: number,
    token: string,
    options: McpServerOptions,
  ) {
    this.server = server;
    this.port = port;
    this.token = token;
    this.url = `http://127.0.0.1:${port}${MCP_ENDPOINT_PATH}`;
    this.version = options.version;
    this.log = options.log;
    this.toolsByName = new Map(options.tools.map((t) => [t.name, t]));
    this.toolListPayload = options.tools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: t.annotations,
    }));
    this.legacyToolListPayload = options.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: t.annotations,
    }));
  }

  static async start(options: McpServerOptions): Promise<McpServer> {
    const token = randomBytes(32).toString('hex');
    let instance: McpServer | undefined;
    const server = http.createServer((req, res) => {
      if (!instance) {
        res.statusCode = 503;
        res.end();
        return;
      }
      void instance.handleHttp(req, res).catch((err) => {
        options.log?.(`[mcp] Unhandled HTTP error: ${errorMessage(err)}`);
        if (!res.writableEnded) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(rpcError(null, -32603, 'Internal error')));
        }
      });
    });
    server.headersTimeout = HEADERS_TIMEOUT_MS;
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    server.on('error', (err) => {
      options.log?.(`[mcp] Server error: ${errorMessage(err)}`);
    });
    const address = server.address() as AddressInfo;
    instance = new McpServer(server, address.port, token, options);
    return instance;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessions.clear();
    try {
      this.server.close();
      this.server.closeAllConnections?.();
    } catch {
      // Best-effort teardown on extension deactivation.
    }
  }

  private isAllowedHost(hostHeader: string | undefined): boolean {
    if (!hostHeader) return false;
    const normalized = hostHeader.trim().toLowerCase();
    return normalized === `127.0.0.1:${this.port}`
      || normalized === '127.0.0.1'
      || normalized === `localhost:${this.port}`
      || normalized === 'localhost'
      || normalized === `[::1]:${this.port}`
      || normalized === '[::1]';
  }

  private resolveAllowedOrigin(originHeader: string | undefined): { allowed: boolean; corsOrigin?: string } {
    if (!originHeader) return { allowed: true };
    if (originHeader === 'null') return { allowed: true, corsOrigin: 'null' };
    try {
      const parsed = new URL(originHeader);
      const port = /^\d{1,5}$/.test(parsed.port) ? `:${parsed.port}` : '';
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const proto = parsed.protocol === 'https:' ? 'https:' : 'http:';
        const host = parsed.hostname.toLowerCase();
        if (host === '127.0.0.1') return { allowed: true, corsOrigin: `${proto}//127.0.0.1${port}` };
        if (host === 'localhost') return { allowed: true, corsOrigin: `${proto}//localhost${port}` };
        if (host === '[::1]' || host === '::1') return { allowed: true, corsOrigin: `${proto}//[::1]${port}` };
        return { allowed: false };
      }
      if (parsed.protocol === 'vscode-file:' || parsed.protocol === 'vscode-webview:') {
        const proto = parsed.protocol === 'vscode-file:' ? 'vscode-file:' : 'vscode-webview:';
        if (/^[a-z0-9._-]+$/i.test(parsed.hostname)) {
          return { allowed: true, corsOrigin: `${proto}//${parsed.hostname}${port}` };
        }
      }
      return { allowed: false };
    } catch {
      return { allowed: false };
    }
  }

  private isAuthorized(authHeader: string | undefined): boolean {
    if (!authHeader) return false;
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match) return false;
    return tokensMatch(this.token, match[1]);
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const method = (req.method ?? '').toUpperCase();
    const requestPath = (req.url ?? '/').split('?', 1)[0];
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

    if (!this.isAllowedHost(req.headers.host)) {
      this.log?.(`[mcp] Rejected ${method} ${requestPath}: 403 forbidden host (${String(req.headers.host ?? '')})`);
      res.statusCode = 403;
      res.end('Forbidden host');
      return;
    }
    const originCheck = this.resolveAllowedOrigin(originHeader);
    if (!originCheck.allowed) {
      this.log?.(`[mcp] Rejected ${method} ${requestPath}: 403 forbidden origin (${String(originHeader ?? '')})`);
      res.statusCode = 403;
      res.end('Forbidden origin');
      return;
    }
    if (originCheck.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', originCheck.corsOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, MCP-Protocol-Version');
    }

    if (requestPath !== MCP_ENDPOINT_PATH && requestPath !== `${MCP_ENDPOINT_PATH}/`) {
      this.log?.(`[mcp] Rejected ${method} ${requestPath}: 404 not found`);
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Methods', 'POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version');
      res.end();
      return;
    }

    if (method === 'GET') {
      // Streamable HTTP servers without server-initiated notifications return 405 on GET
      // before auth checks so clients probing GET without auth headers do not enter OAuth retries.
      res.statusCode = 405;
      res.setHeader('Allow', 'POST, DELETE, OPTIONS');
      res.end('Method Not Allowed');
      return;
    }

    if (!this.isAuthorized(req.headers.authorization)) {
      this.log?.(`[mcp] Rejected ${method} ${requestPath}: 401 unauthorized`);
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.end('Unauthorized');
      return;
    }

    if (method === 'DELETE') {
      const sessionId = typeof req.headers['mcp-session-id'] === 'string'
        ? req.headers['mcp-session-id']
        : undefined;
      if (sessionId) this.sessions.delete(sessionId);
      res.statusCode = 204;
      res.end();
      return;
    }
    if (method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Allow', 'POST, DELETE, OPTIONS');
      res.end('Method Not Allowed');
      return;
    }

    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
    const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
    if (mediaType && mediaType !== 'application/json') {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 415 unsupported media type (${mediaType})`);
      res.statusCode = 415;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32600, 'Unsupported Media Type: expected application/json')));
      return;
    }

    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
        this.log?.(`[mcp] Rejected POST ${requestPath}: 413 declared Content-Length ${declaredLength}`);
        res.statusCode = 413;
        res.setHeader('Connection', 'close');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(rpcError(null, -32700, 'Request body too large')));
        req.resume();
        return;
      }
    }

    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 429 too many concurrent requests`);
      res.statusCode = 429;
      res.setHeader('Retry-After', '1');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32000, 'Too many concurrent requests')));
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode === 413 ? 413 : 400;
      const message = status === 413 ? 'Request body too large' : 'Failed to read request body';
      this.log?.(`[mcp] Rejected POST ${requestPath}: ${status} ${message}`);
      res.statusCode = status;
      if (status === 413) res.setHeader('Connection', 'close');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32700, message)));
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 400 parse error`);
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32700, 'Parse error')));
      return;
    }

    const messages: JsonRpcRequest[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? [parsed as JsonRpcRequest]
        : [];
    if (messages.length === 0) {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 400 empty/invalid request`);
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32600, 'Invalid Request')));
      return;
    }
    if (Array.isArray(parsed) && messages.length > MAX_BATCH_SIZE) {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 400 batch size ${messages.length} exceeds ${MAX_BATCH_SIZE}`);
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32600, `Batch size exceeds maximum of ${MAX_BATCH_SIZE}`)));
      return;
    }

    const incomingSessionId = typeof req.headers['mcp-session-id'] === 'string'
      ? req.headers['mcp-session-id']
      : undefined;
    const headerProtocolVersion = typeof req.headers['mcp-protocol-version'] === 'string'
      ? req.headers['mcp-protocol-version'].trim()
      : undefined;
    const isInitialize = messages.some((m) => m && typeof m === 'object' && m.method === 'initialize');
    if (
      headerProtocolVersion
      && !isInitialize
      && !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(headerProtocolVersion)
    ) {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 400 unsupported MCP-Protocol-Version ${headerProtocolVersion}`);
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${headerProtocolVersion}`)));
      return;
    }
    if (incomingSessionId && !isInitialize && !this.sessions.has(incomingSessionId)) {
      this.log?.(`[mcp] Rejected POST ${requestPath}: 404 unknown session`);
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(rpcError(null, -32000, 'Unknown MCP session')));
      return;
    }

    const abortController = new AbortController();
    const onClose = (): void => {
      if (!res.writableEnded) abortController.abort();
    };
    req.once('aborted', onClose);
    res.once('close', onClose);

    this.inFlight++;
    let createdSessionId: string | undefined;
    let negotiatedVersion: string | undefined = (incomingSessionId ? this.sessions.get(incomingSessionId) : undefined)
      ?? headerProtocolVersion;
    const responses: JsonRpcResponse[] = [];
    try {
      for (const msg of messages) {
        const outcome = await this.handleRpcMessage(msg, abortController.signal, negotiatedVersion);
        if (outcome.sessionId) createdSessionId = outcome.sessionId;
        if (outcome.protocolVersion) negotiatedVersion = outcome.protocolVersion;
        if (outcome.response) responses.push(outcome.response);
      }
    } finally {
      this.inFlight--;
      req.removeListener('aborted', onClose);
      res.removeListener('close', onClose);
    }

    if (res.writableEnded || res.destroyed) return;

    if (createdSessionId) {
      res.setHeader('Mcp-Session-Id', createdSessionId);
    } else if (incomingSessionId) {
      res.setHeader('Mcp-Session-Id', incomingSessionId);
    }
    if (negotiatedVersion) {
      res.setHeader('MCP-Protocol-Version', negotiatedVersion);
    }

    if (responses.length === 0) {
      res.statusCode = 202;
      res.end();
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(Array.isArray(parsed) ? responses : responses[0]));
  }

  private async handleRpcMessage(
    msg: JsonRpcRequest,
    signal: AbortSignal,
    sessionProtocolVersion?: string,
  ): Promise<{ response?: JsonRpcResponse; sessionId?: string; protocolVersion?: string }> {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { response: rpcError(null, -32600, 'Invalid Request') };
    }
    const hasId = msg.id !== undefined;
    const id = hasId ? (msg.id ?? null) : null;

    if (msg.jsonrpc !== '2.0') {
      return hasId ? { response: rpcError(id, -32600, 'Invalid Request') } : {};
    }

    // Client-sent JSON-RPC responses (e.g. response to ping/sampling) have no `method` and expect 202 Accepted.
    if (msg.method === undefined && ('result' in msg || 'error' in msg)) {
      return {};
    }
    if (typeof msg.method !== 'string') {
      return hasId ? { response: rpcError(id, -32600, 'Invalid Request') } : {};
    }

    // Notifications carry no `id` and expect no response payload.
    if (!hasId) return {};

    switch (msg.method) {
      case 'initialize': {
        const params = (msg.params && typeof msg.params === 'object')
          ? (msg.params as { protocolVersion?: unknown })
          : {};
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : requested > SUPPORTED_PROTOCOL_VERSIONS[0]
            ? SUPPORTED_PROTOCOL_VERSIONS[0]
            : DEFAULT_PROTOCOL_VERSION;
        const sessionId = randomBytes(16).toString('hex');
        if (this.sessions.size >= MAX_SESSIONS) {
          const oldest = this.sessions.keys().next().value;
          if (oldest !== undefined) this.sessions.delete(oldest);
        }
        this.sessions.set(sessionId, protocolVersion);
        this.log?.(`[mcp] Initialized session ${sessionId.slice(0, 8)} (protocol ${protocolVersion})`);
        const supportsTitle = STRUCTURED_CONTENT_VERSIONS.has(protocolVersion);
        return {
          sessionId,
          protocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
              },
              serverInfo: {
                name: 'openjs',
                ...(supportsTitle ? { title: 'OpenJS' } : {}),
                version: this.version,
              },
              instructions: SERVER_INSTRUCTIONS,
            },
          },
        };
      }

      case 'ping':
        return { response: { jsonrpc: '2.0', id, result: {} } };

      case 'tools/list': {
        const supportsTitle = !sessionProtocolVersion || STRUCTURED_CONTENT_VERSIONS.has(sessionProtocolVersion);
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              tools: supportsTitle ? this.toolListPayload : this.legacyToolListPayload,
            },
          },
        };
      }

      case 'tools/call':
        return { response: await this.handleToolCall(id, msg.params, signal, sessionProtocolVersion) };

      default:
        return { response: rpcError(id, -32601, `Method not found: ${msg.method}`) };
    }
  }

  private async handleToolCall(
    id: string | number | null,
    params: unknown,
    signal: AbortSignal,
    protocolVersion?: string,
  ): Promise<JsonRpcResponse> {
    if (!params || typeof params !== 'object') {
      return rpcError(id, -32602, 'Invalid params: expected object');
    }
    const { name, arguments: rawArgs } = params as { name?: unknown; arguments?: unknown };
    if (typeof name !== 'string' || !name) {
      return rpcError(id, -32602, 'Invalid params: missing tool name');
    }
    const tool = this.toolsByName.get(name);
    if (!tool) {
      return rpcError(id, -32602, `Unknown tool: ${name}`);
    }
    if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
      return rpcError(id, -32602, 'Invalid params: arguments must be an object');
    }
    const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
    const allowStructured = !protocolVersion || STRUCTURED_CONTENT_VERSIONS.has(protocolVersion);
    try {
      const result = await tool.invoke(args, signal);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: result.text }],
          ...(allowStructured && result.structuredContent ? { structuredContent: result.structuredContent } : {}),
          ...(result.isError ? { isError: true } : {}),
        },
      };
    } catch (err) {
      const message = errorMessage(err);
      this.log?.(`[mcp] Tool ${name} failed: ${message}`);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: message }],
          isError: true,
        },
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Line / column & formatting helpers (1-based for MCP callers)
// ---------------------------------------------------------------------------

function buildLineStarts(src: string): number[] {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(starts: readonly number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: Math.max(1, offset - starts[lo] + 1) };
}

function lineColToOffset(src: string, line: number, column = 1): number {
  const starts = buildLineStarts(src);
  const clampedLine = Math.max(1, Math.min(Math.floor(line), starts.length));
  const lineStart = starts[clampedLine - 1];
  const lineEnd = clampedLine < starts.length ? starts[clampedLine] - 1 : src.length;
  const colOffset = Math.max(0, Math.floor(column) - 1);
  return Math.min(lineStart + colOffset, lineEnd);
}

/**
 * Resolves a 1-based line + optional 1-based column to a character offset.
 * When `explicitColumn` is omitted, snaps to a declaration's identifier on
 * that line if one exists, otherwise the first non-whitespace character.
 */
function resolveOffsetOnLine(doc: Doc, line: number, explicitColumn?: number): number {
  if (explicitColumn !== undefined) {
    return lineColToOffset(doc.src, line, explicitColumn);
  }
  const starts = buildLineStarts(doc.src);
  const clampedLine = Math.max(1, Math.min(Math.floor(line), starts.length));
  const lineStart = starts[clampedLine - 1];
  const lineEnd = clampedLine < starts.length ? starts[clampedLine] - 1 : doc.src.length;

  for (const s of doc.info.symbols) {
    if (s.nameStart >= lineStart && s.nameStart <= lineEnd) return s.nameStart;
    if (s.members) {
      for (const m of s.members) {
        if (m.nameStart >= lineStart && m.nameStart <= lineEnd) return m.nameStart;
      }
    }
  }

  let off = lineStart;
  while (off < lineEnd && (doc.src[off] === ' ' || doc.src[off] === '\t')) off++;
  return off;
}

function linePreview(src: string, starts: readonly number[], offset: number): string {
  const { line } = offsetToLineCol(starts, offset);
  const start = starts[line - 1];
  const end = line < starts.length ? starts[line] - 1 : src.length;
  const text = src.slice(start, end).replace(/\r$/, '').trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function formatSymSignature(sym: Sym): string {
  const mods = sym.modifiers?.length ? `${sym.modifiers.join(' ')} ` : '';
  const asyncKw = sym.async && !mods.includes('async') ? 'async ' : '';
  const tp = sym.typeParams?.length ? `<${sym.typeParams.join(', ')}>` : '';
  if (sym.kind === 'function' || sym.kind === 'method') {
    const params = (sym.params ?? []).map((p) =>
      `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}${p.type ? `: ${p.type}` : ''}`).join(', ');
    const ret = sym.type ? `: ${sym.type}` : '';
    const kw = sym.kind === 'function' ? 'function ' : '';
    return `${mods}${asyncKw}${kw}${sym.name}${tp}(${params})${ret}`;
  }
  if (sym.kind === 'class' || sym.kind === 'interface') {
    const bases = sym.bases?.length ? ` extends ${sym.bases.join(', ')}` : '';
    return `${mods}${sym.kind} ${sym.name}${tp}${bases}`;
  }
  if (sym.kind === 'typeAlias') {
    return `type ${sym.name}${tp}${sym.type ? ` = ${sym.type}` : ''}`;
  }
  if (sym.kind === 'enum') {
    return `enum ${sym.name}`;
  }
  const kindLabel = sym.kind === 'constant' ? 'const ' : sym.kind === 'variable' ? 'let ' : '';
  return `${mods}${kindLabel}${sym.name}${sym.type ? `: ${sym.type}` : ''}`;
}

function clampLimit(raw: unknown, fallback: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(Math.floor(raw), max));
}

function readOnlyAnnotations(title: string): McpToolAnnotations {
  return {
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
}

function ok(data: Record<string, unknown>): McpToolResult {
  return {
    text: JSON.stringify(data, null, 2),
    structuredContent: data,
  };
}

function fail(message: string): McpToolResult {
  return { text: message, isError: true };
}

function findSymbolsByName(host: McpToolHost, query: string): Sym[] {
  const exact = host.index.findFqn(query);
  const candidates = exact.length > 0 ? [...exact] : [...host.index.findShort(query)];
  candidates.sort((a, b) => Number(host.isStub(a.uri)) - Number(host.isStub(b.uri)));
  return candidates;
}

async function resolveTargetSym(
  host: McpToolHost,
  args: Record<string, unknown>,
): Promise<{
  sym?: Sym;
  otherMatches?: Sym[];
  doc?: Doc;
  offset?: number;
  localName?: string;
  localScope?: import('./ast').Node;
  localStart?: number;
  localEnd?: number;
  error?: string;
}> {
  const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;
  const line = typeof args.line === 'number' && Number.isFinite(args.line) ? args.line : undefined;
  const explicitColumn = typeof args.column === 'number' && Number.isFinite(args.column) ? args.column : undefined;
  const symbol = typeof args.symbol === 'string' && args.symbol.trim() ? args.symbol.trim() : undefined;

  if (file && line !== undefined) {
    const uri = host.resolveFileUri(file);
    if (!uri) return { error: `File not found in workspace: ${file}` };
    const doc = await host.docAt(uri);
    if (!doc) return { error: `Could not read file: ${file}` };
    const offset = resolveOffsetOnLine(doc, line, explicitColumn);
    const resolved = host.service.resolve(doc, offset, true);
    if (!resolved) return { doc, offset, error: `No symbol found at ${host.displayPath(uri)}:${line}:${explicitColumn ?? 1}` };
    if (resolved.local) {
      return {
        doc,
        offset,
        localName: resolved.local.name,
        localScope: resolved.local.scopeNode,
        localStart: resolved.local.start,
        localEnd: resolved.local.end,
      };
    }
    return { doc, offset, sym: resolved.syms[0] };
  }

  if (symbol) {
    const matches = findSymbolsByName(host, symbol);
    if (matches.length === 0) return { error: `Symbol not found: ${symbol}` };
    const sym = matches[0];
    const doc = await host.docAt(sym.uri);
    return { sym, otherMatches: matches.length > 1 ? matches.slice(1, 11) : undefined, doc };
  }

  return { error: 'Provide either { file, line, column? } or { symbol }.' };
}

async function formatOtherMatches(
  host: McpToolHost,
  otherMatches: readonly Sym[] | undefined,
  cache = new Map<string, readonly number[]>(),
): Promise<Array<{ fqn: string; kind: string; file: string; line: number }> | undefined> {
  if (!otherMatches || otherMatches.length === 0) return undefined;
  return Promise.all(otherMatches.map(async (s) => {
    const loc = await symLocation(host, s, cache);
    return { fqn: s.fqn, kind: s.kind, file: loc.file, line: loc.line };
  }));
}

interface RefEntry {
  file: string;
  line: number;
  column: number;
  endColumn: number;
  preview: string;
}

async function collectReferences(
  host: McpToolHost,
  target: Awaited<ReturnType<typeof resolveTargetSym>>,
  options: { includeDeclaration: boolean; includeTemplates: boolean; limit: number; signal: AbortSignal },
): Promise<{
  symbol: string;
  kind: string;
  fileCount: number;
  total: number;
  truncated: boolean;
  references: RefEntry[];
  cancelled?: boolean;
  error?: string;
}> {
  const { includeDeclaration, includeTemplates, limit, signal } = options;
  const refs: RefEntry[] = [];
  const touchedFiles = new Set<string>();
  let total = 0;

  if (target.localName && target.doc) {
    const starts = buildLineStarts(target.doc.src);
    const all = host.service.referencesInDoc(target.doc, target.localName, target.localScope)
      .filter((r) => includeDeclaration || r.start !== target.localStart || r.end !== target.localEnd);
    total = all.length;
    const display = host.displayPath(target.doc.uri);
    if (total > 0) touchedFiles.add(display);
    for (const r of all.slice(0, limit)) {
      const startPos = offsetToLineCol(starts, r.start);
      const endPos = offsetToLineCol(starts, r.end);
      refs.push({
        file: display,
        line: startPos.line,
        column: startPos.column,
        endColumn: endPos.line === startPos.line ? endPos.column : startPos.column + (r.end - r.start),
        preview: linePreview(target.doc.src, starts, r.start),
      });
    }
    return {
      symbol: target.localName,
      kind: 'local',
      fileCount: touchedFiles.size,
      total,
      truncated: total > refs.length,
      references: refs,
    };
  }

  const sym = target.sym;
  if (!sym) {
    return { symbol: '', kind: '', fileCount: 0, total: 0, truncated: false, references: [], error: 'Could not resolve target symbol.' };
  }

  const pushRef = (uri: string, src: string, starts: readonly number[], start: number, end: number): void => {
    total++;
    const display = host.displayPath(uri);
    touchedFiles.add(display);
    if (refs.length < limit) {
      const startPos = offsetToLineCol(starts, start);
      const endPos = offsetToLineCol(starts, end);
      refs.push({
        file: display,
        line: startPos.line,
        column: startPos.column,
        endColumn: endPos.line === startPos.line ? endPos.column : startPos.column + (end - start),
        preview: linePreview(src, starts, start),
      });
    }
  };

  const ownerInfo = host.index.files.get(sym.uri);
  const controllerId = ownerInfo && !ownerInfo.isDts ? stimulusIdentifier(ownerInfo.relPath) : undefined;

  if (sym.name === 'default') {
    if (ownerInfo) {
      for (const f of host.index.files.values()) {
        if (signal.aborted) {
          return { symbol: sym.fqn, kind: sym.kind, fileCount: touchedFiles.size, total, truncated: false, references: refs, cancelled: true };
        }
        if (f.uri === sym.uri || f.isDts) continue;
        for (const imp of f.imports) {
          if (imp.imported !== 'default') continue;
          if (host.index.resolveModule(f, imp.specifier).some((m) => m.uri === sym.uri)) {
            const text = await host.textAt(f.uri);
            if (text) pushRef(f.uri, text.src, buildLineStarts(text.src), imp.start, imp.end);
          }
        }
      }
    }
    if (includeDeclaration) {
      const text = await host.textAt(sym.uri);
      if (text) pushRef(sym.uri, text.src, buildLineStarts(text.src), sym.nameStart, sym.nameEnd);
    }
  } else {
    const candidateUris = host.candidateUris(sym.name);
    for (let i = 0; i < candidateUris.length; i += 32) {
      if (signal.aborted) {
        return { symbol: sym.fqn, kind: sym.kind, fileCount: touchedFiles.size, total, truncated: false, references: refs, cancelled: true };
      }
      const batch = await Promise.all(
        candidateUris.slice(i, i + 32).map(async (u) => ({ uri: u, doc: await host.docAt(u) })),
      );
      for (const { uri: u, doc: candidate } of batch) {
        if (!candidate) continue;
        const matches = host.service.referencesInDoc(candidate, sym.name);
        if (matches.length === 0) continue;
        const starts = buildLineStarts(candidate.src);
        for (const r of matches) {
          if (!includeDeclaration && u === sym.uri && r.start === sym.nameStart && r.end === sym.nameEnd) {
            continue;
          }
          pushRef(u, candidate.src, starts, r.start, r.end);
        }
      }
    }
  }

  if (includeTemplates && controllerId) {
    const templateRefs = sym.kind === 'class'
      ? host.stimulusControllerRefs(controllerId)
      : sym.kind === 'method'
        ? host.stimulusActionRefs(controllerId, sym.name)
        : sym.kind === 'property' && sym.name === 'targets'
          ? host.stimulusTargetRefs(controllerId)
          : [];
    for (const tr of templateRefs) {
      if (signal.aborted) {
        return { symbol: sym.fqn, kind: sym.kind, fileCount: touchedFiles.size, total, truncated: false, references: refs, cancelled: true };
      }
      const text = await host.textAt(tr.uri);
      if (text) pushRef(tr.uri, text.src, buildLineStarts(text.src), tr.start, tr.end);
    }
  }

  return {
    symbol: sym.fqn,
    kind: sym.kind,
    fileCount: touchedFiles.size,
    total,
    truncated: total > refs.length,
    references: refs,
  };
}

async function symLocation(
  host: McpToolHost,
  sym: Sym,
  lineStartsCache: Map<string, readonly number[]>,
): Promise<{ file: string; line: number; column: number }> {
  let starts = lineStartsCache.get(sym.uri);
  if (!starts) {
    const text = await host.textAt(sym.uri);
    starts = text ? buildLineStarts(text.src) : [0];
    lineStartsCache.set(sym.uri, starts);
  }
  const pos = offsetToLineCol(starts, sym.nameStart);
  return { file: host.displayPath(sym.uri), ...pos };
}

// ---------------------------------------------------------------------------
// OpenJS read-only MCP tool definitions (12 tools)
// ---------------------------------------------------------------------------

export function buildOpenJsTools(host: McpToolHost): McpToolDefinition[] {
  return [
    {
      name: 'openjs_workspace_summary',
      title: 'Workspace Summary',
      description: 'Return workspace folders, indexed JS/TS file and symbol counts (excluding built-in stubs), tsconfig/jsconfig target and path aliases, and discovered .env key names (never values).',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Workspace Summary'),
      async invoke() {
        await host.ready();
        const counts = host.counts();
        const tc = host.index.tsconfig;
        const envKeys = host.envKeyNames();
        return ok({
          folders: host.workspaceFolders(),
          counts,
          target: host.targetVersion() ?? tc.target ?? null,
          tsconfig: {
            target: tc.target ?? null,
            baseUrl: tc.baseUrl ?? null,
            outDir: tc.outDir ?? null,
            paths: tc.paths ?? {},
            exclude: tc.exclude ?? [],
          },
          envKeyCount: envKeys.length,
          envKeys: envKeys.slice(0, 100),
        });
      },
    },

    {
      name: 'openjs_find_symbols',
      title: 'Find Symbols',
      description: 'Search workspace symbols by fuzzy query, or return the full symbol outline (classes, functions, methods, interfaces, types, constants) of a specific file.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path for a single-file outline.' },
          query: { type: 'string', description: 'Fuzzy symbol name query across the workspace (ignored when file is set).' },
          kind: {
            type: 'string',
            description: 'Optional symbol kind filter (e.g. function, class, method, interface, typeAlias, enum, variable, constant, property).',
          },
          includeStubs: { type: 'boolean', description: 'Include built-in ES/DOM/Node and @types .d.ts symbols (default false).' },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum symbols to return (default 50, max 200).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Find Symbols'),
      async invoke(args, signal) {
        await host.ready();
        const kindFilter = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim() as SymKind : undefined;
        const includeStubs = args.includeStubs === true;
        const limit = clampLimit(args.limit, 50, 200);
        const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;

        if (file) {
          const uri = host.resolveFileUri(file);
          if (!uri) return fail(`File not found in workspace: ${file}`);
          const doc = await host.docAt(uri);
          if (!doc) return fail(`Could not read file: ${file}`);
          const starts = buildLineStarts(doc.src);
          const flat: Sym[] = [];
          for (const s of doc.info.symbols) {
            flat.push(s);
            if (s.members) {
              for (const m of s.members) flat.push(m);
            }
          }
          const filtered = kindFilter ? flat.filter((s) => s.kind === kindFilter) : flat;
          const items = filtered.slice(0, limit).map((s) => {
            const startPos = offsetToLineCol(starts, s.nameStart);
            const endPos = offsetToLineCol(starts, s.end);
            return {
              name: s.name,
              fqn: s.fqn,
              kind: s.kind,
              signature: formatSymSignature(s),
              exported: Boolean(s.exported),
              deprecated: Boolean(s.deprecated),
              container: s.container ?? null,
              line: startPos.line,
              column: startPos.column,
              endLine: endPos.line,
            };
          });
          return ok({
            file: host.displayPath(uri),
            total: filtered.length,
            truncated: filtered.length > items.length,
            symbols: items,
          });
        }

        const query = typeof args.query === 'string' ? args.query.trim() : '';
        const q = query.toLowerCase();
        const matched: Sym[] = [];
        let total = 0;

        const scanPass = (stubsOnly: boolean): boolean => {
          for (const fileInfo of host.index.files.values()) {
            if (signal.aborted) return false;
            const isStubFile = host.isStub(fileInfo.uri) || fileInfo.isDts;
            if (stubsOnly ? !isStubFile : isStubFile) continue;
            for (const sym of fileInfo.symbols) {
              if (!kindFilter || sym.kind === kindFilter) {
                if (!q || fuzzyMatch(sym.name.toLowerCase(), q) || fuzzyMatch(sym.fqn.toLowerCase(), q)) {
                  total++;
                  if (matched.length < limit) matched.push(sym);
                }
              }
              for (const m of sym.members ?? []) {
                if (!kindFilter || m.kind === kindFilter) {
                  if (!q || fuzzyMatch(m.name.toLowerCase(), q) || fuzzyMatch(m.fqn.toLowerCase(), q)) {
                    total++;
                    if (matched.length < limit) matched.push(m);
                  }
                }
              }
            }
          }
          return true;
        };

        if (!scanPass(false)) return fail('Request cancelled.');
        if (includeStubs && !scanPass(true)) return fail('Request cancelled.');

        const cache = new Map<string, readonly number[]>();
        const symbols = await Promise.all(matched.map(async (s) => {
          const loc = await symLocation(host, s, cache);
          return {
            name: s.name,
            fqn: s.fqn,
            kind: s.kind,
            signature: formatSymSignature(s),
            exported: Boolean(s.exported),
            deprecated: Boolean(s.deprecated),
            container: s.container ?? null,
            ...loc,
          };
        }));
        return ok({
          query,
          total,
          truncated: total > symbols.length,
          symbols,
        });
      },
    },

    {
      name: 'openjs_symbol_info',
      title: 'Symbol Info & Type',
      description: 'Return signature, inferred type, JSDoc summary/tags (@param, @returns, @throws, @deprecated), and declaration location for a symbol at file:line:column or by name.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
          line: { type: 'integer', minimum: 1, description: '1-based line number.' },
          column: { type: 'integer', minimum: 1, description: '1-based column number (optional; snaps to declaration on the line when omitted).' },
          symbol: { type: 'string', description: 'Symbol name or FQN when not querying by position.' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Symbol Info & Type'),
      async invoke(args) {
        await host.ready();
        const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;
        const line = typeof args.line === 'number' && Number.isFinite(args.line) ? args.line : undefined;
        const explicitColumn = typeof args.column === 'number' && Number.isFinite(args.column) ? args.column : undefined;
        const symbol = typeof args.symbol === 'string' && args.symbol.trim() ? args.symbol.trim() : undefined;
        const cache = new Map<string, readonly number[]>();

        if (file && line !== undefined) {
          const uri = host.resolveFileUri(file);
          if (!uri) return fail(`File not found in workspace: ${file}`);
          const doc = await host.docAt(uri);
          if (!doc) return fail(`Could not read file: ${file}`);
          const offset = resolveOffsetOnLine(doc, line, explicitColumn);
          const pos = offsetToLineCol(buildLineStarts(doc.src), offset);
          const hover = host.service.hover(doc, offset);
          const resolved = host.service.resolve(doc, offset, true);
          const typeSym = host.service.typeOfAt(doc, offset);
          if (!hover && !resolved) {
            return fail(`No symbol or type info at ${host.displayPath(uri)}:${line}:${explicitColumn ?? 1}`);
          }
          const primary = resolved?.syms[0];
          const declaration = primary ? await symLocation(host, primary, cache) : null;
          return ok({
            file: host.displayPath(uri),
            line: pos.line,
            column: pos.column,
            signature: hover?.signature ?? (primary ? formatSymSignature(primary) : resolved?.local ? `${resolved.local.name}${resolved.local.type ? `: ${resolved.local.type}` : ''}` : null),
            kind: primary?.kind ?? (resolved?.local ? 'local' : null),
            fqn: primary?.fqn ?? null,
            summary: hover?.summary ?? primary?.summary ?? null,
            deprecated: Boolean(hover?.deprecated ?? primary?.deprecated),
            docsUrl: hover?.docsUrl ?? null,
            notes: hover?.notes ?? primary?.notes ?? null,
            inferredType: typeSym ? { name: typeSym.name, fqn: typeSym.fqn, kind: typeSym.kind } : null,
            declaration,
          });
        }

        if (symbol) {
          const matches = findSymbolsByName(host, symbol);
          if (matches.length === 0) return fail(`Symbol not found: ${symbol}`);
          const primary = matches[0];
          const declaration = await symLocation(host, primary, cache);
          const otherMatches = await formatOtherMatches(host, matches.slice(1, 11), cache);
          const members = (primary.members ?? []).slice(0, 50).map((m) => ({
            name: m.name,
            kind: m.kind,
            signature: formatSymSignature(m),
            deprecated: Boolean(m.deprecated),
          }));
          return ok({
            name: primary.name,
            fqn: primary.fqn,
            kind: primary.kind,
            signature: formatSymSignature(primary),
            exported: Boolean(primary.exported),
            deprecated: Boolean(primary.deprecated),
            summary: primary.summary ?? null,
            notes: primary.notes ?? null,
            declaration,
            memberCount: primary.members?.length ?? 0,
            members,
            ...(otherMatches ? { otherMatches } : {}),
          });
        }

        return fail('Provide either { file, line, column? } or { symbol }.');
      },
    },

    {
      name: 'openjs_find_definition',
      title: 'Find Definition',
      description: 'Resolve definitions, type definitions, implementations, or overridden base methods for the symbol or import specifier at file:line:column.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
          line: { type: 'integer', minimum: 1, description: '1-based line number.' },
          column: { type: 'integer', minimum: 1, description: '1-based column number (optional; snaps to declaration on the line when omitted).' },
          kind: {
            type: 'string',
            enum: ['all', 'definition', 'typeDefinition', 'implementation', 'override'],
            description: 'Which resolution targets to return (default "all").',
          },
        },
        required: ['file', 'line'],
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Find Definition'),
      async invoke(args) {
        await host.ready();
        const file = typeof args.file === 'string' ? args.file.trim() : '';
        const line = typeof args.line === 'number' && Number.isFinite(args.line) ? args.line : undefined;
        const explicitColumn = typeof args.column === 'number' && Number.isFinite(args.column) ? args.column : undefined;
        const kind = typeof args.kind === 'string' ? args.kind : 'all';
        if (!file || line === undefined) return fail('Provide { file, line, column? }.');

        const uri = host.resolveFileUri(file);
        if (!uri) return fail(`File not found in workspace: ${file}`);
        const doc = await host.docAt(uri);
        if (!doc) return fail(`Could not read file: ${file}`);
        const offset = resolveOffsetOnLine(doc, line, explicitColumn);
        const resolvedPos = offsetToLineCol(buildLineStarts(doc.src), offset);
        const resolved = host.service.resolve(doc, offset, true);
        const cache = new Map<string, readonly number[]>();

        const definitions: Array<{ name: string; fqn: string; kind: string; file: string; line: number; column: number; isStub: boolean }> = [];
        const typeDefinitions: typeof definitions = [];
        const implementations: typeof definitions = [];
        const overrides: typeof definitions = [];

        const pushSym = async (target: typeof definitions, sym: Sym): Promise<void> => {
          const loc = await symLocation(host, sym, cache);
          target.push({
            name: sym.name,
            fqn: sym.fqn,
            kind: sym.kind,
            ...loc,
            isStub: host.isStub(sym.uri),
          });
        };

        if (resolved?.moduleSpec && (kind === 'all' || kind === 'definition')) {
          const files = host.index.resolveModule(doc.info, resolved.moduleSpec);
          for (const f of files) {
            definitions.push({
              name: resolved.moduleSpec,
              fqn: f.moduleKey,
              kind: 'module',
              file: host.displayPath(f.uri),
              line: 1,
              column: 1,
              isStub: host.isStub(f.uri),
            });
          }
        }

        if (resolved?.local && (kind === 'all' || kind === 'definition')) {
          const starts = buildLineStarts(doc.src);
          const pos = offsetToLineCol(starts, resolved.local.start);
          definitions.push({
            name: resolved.local.name,
            fqn: resolved.local.name,
            kind: resolved.local.isParam ? 'parameter' : 'local',
            file: host.displayPath(uri),
            ...pos,
            isStub: false,
          });
        }

        if (resolved?.syms.length) {
          if (kind === 'all' || kind === 'definition') {
            for (const s of resolved.syms) await pushSym(definitions, s);
          }
          const primary = resolved.syms[0];
          if (kind === 'all' || kind === 'implementation') {
            for (const sub of host.index.subtypesOf(primary)) await pushSym(implementations, sub);
          }
          if (kind === 'all' || kind === 'override') {
            const ov = host.service.overrideTarget(primary);
            if (ov) await pushSym(overrides, ov);
          }
        }

        if (kind === 'all' || kind === 'typeDefinition') {
          const typeSym = host.service.typeOfAt(doc, offset);
          if (typeSym) await pushSym(typeDefinitions, typeSym);
        }

        return ok({
          file: host.displayPath(uri),
          line: resolvedPos.line,
          column: resolvedPos.column,
          definitions,
          typeDefinitions,
          implementations,
          overrides,
        });
      },
    },

    {
      name: 'openjs_find_references',
      title: 'Find References',
      description: 'Find all references to a symbol across the workspace (including local bindings, default exports, and Stimulus template references) with line previews.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
          line: { type: 'integer', minimum: 1, description: '1-based line number.' },
          column: { type: 'integer', minimum: 1, description: '1-based column number (optional; snaps to declaration on the line when omitted).' },
          symbol: { type: 'string', description: 'Symbol name or FQN when not querying by position.' },
          includeDeclaration: { type: 'boolean', description: 'Include the declaration site in results (default true).' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum references to return (default 100, max 500).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Find References'),
      async invoke(args, signal) {
        await host.ready();
        const includeDeclaration = args.includeDeclaration !== false;
        const limit = clampLimit(args.limit, 100, 500);
        const target = await resolveTargetSym(host, args);
        if (target.error) return fail(target.error);

        const res = await collectReferences(host, target, {
          includeDeclaration,
          includeTemplates: true,
          limit,
          signal,
        });
        if (res.cancelled) return fail('Request cancelled.');
        if (res.error) return fail(res.error);
        const otherMatches = await formatOtherMatches(host, target.otherMatches);

        return ok({
          symbol: res.symbol,
          kind: res.kind,
          fileCount: res.fileCount,
          total: res.total,
          truncated: res.truncated,
          references: res.references.map(({ file, line, column, preview }) => ({ file, line, column, preview })),
          ...(otherMatches ? { otherMatches } : {}),
        });
      },
    },

    {
      name: 'openjs_diagnostics',
      title: 'Diagnostics',
      description: 'Run OpenJS syntax, compile, ES target version, and conservative semantic checks on a specific file or across the indexed workspace (including unsaved editor buffers, respecting OpenJS diagnostic exclude and severity settings).',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Optional workspace-relative or absolute file path. Omit to check all indexed workspace files.' },
          severity: {
            type: 'string',
            enum: ['error', 'warning', 'information', 'hint'],
            description: 'Optional severity filter.',
          },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum diagnostics to return (default 100, max 500).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Diagnostics'),
      async invoke(args, signal) {
        await host.ready();
        const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;
        const severityFilter = typeof args.severity === 'string' ? args.severity as ProblemSeverity : undefined;
        const limit = clampLimit(args.limit, 100, 500);

        let uris: string[];
        if (file) {
          const uri = host.resolveFileUri(file);
          if (!uri) return fail(`File not found in workspace: ${file}`);
          uris = [uri];
        } else {
          uris = [...host.index.files.keys()].filter((u) => !host.isStub(u));
        }

        const diagnostics: Array<{
          file: string;
          line: number;
          column: number;
          severity: ProblemSeverity;
          code: string;
          message: string;
        }> = [];
        let total = 0;
        let filesChecked = 0;
        let excludedSingleFile = false;

        const addDiag = (
          display: string,
          starts: readonly number[],
          start: number,
          severity: ProblemSeverity,
          code: string,
          message: string,
        ): void => {
          if (severityFilter && severity !== severityFilter) return;
          total++;
          if (diagnostics.length < limit) {
            const pos = offsetToLineCol(starts, start);
            diagnostics.push({ file: display, ...pos, severity, code, message });
          }
        };

        for (let i = 0; i < uris.length; i += 32) {
          if (signal.aborted) return fail('Request cancelled.');
          const batch = await Promise.all(
            uris.slice(i, i + 32).map(async (u) => ({ uri: u, doc: await host.docAt(u) })),
          );
          for (const { uri: u, doc } of batch) {
            if (!doc || doc.info.isDts) continue;
            const cfg = host.diagnosticConfig?.(u);
            if (cfg && (!cfg.enabled || cfg.excluded)) {
              if (file) excludedSingleFile = true;
              continue;
            }
            filesChecked++;
            const display = host.displayPath(u);
            const starts = buildLineStarts(doc.src);
            for (const err of doc.errors) {
              addDiag(display, starts, err.start, 'error', 'syntax-error', err.message);
            }
            if (doc.errors.length === 0 && !doc.tooDeep) {
              for (const err of compileErrors(doc.program)) {
                addDiag(display, starts, err.start, 'error', 'compile-error', err.message);
              }
              const target = cfg?.target ?? host.targetVersion(u) ?? host.index.tsconfig.target;
              if (target) {
                for (const err of versionErrors(doc.program, target)) {
                  addDiag(display, starts, err.start, 'error', 'es-version', err.message);
                }
              }
              if (cfg?.problems !== false) {
                const overrides = cfg?.severity ?? {};
                for (const p of runChecks(doc, host.service)) {
                  const override = overrides[p.code];
                  if (override === 'off') continue;
                  const sev = override && VALID_SEVERITIES.has(override as ProblemSeverity)
                    ? (override as ProblemSeverity)
                    : p.severity;
                  addDiag(display, starts, p.start, sev, p.code, p.message);
                }
              }
            }
          }
        }

        return ok({
          filesChecked,
          ...(excludedSingleFile ? { excluded: true } : {}),
          total,
          truncated: total > diagnostics.length,
          diagnostics,
        });
      },
    },

    {
      name: 'openjs_call_hierarchy',
      title: 'Call Hierarchy',
      description: 'Return incoming callers and/or outgoing callees for a function or method at file:line:column or by symbol name.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
          line: { type: 'integer', minimum: 1, description: '1-based line number.' },
          column: { type: 'integer', minimum: 1, description: '1-based column number (optional; snaps to declaration on the line when omitted).' },
          symbol: { type: 'string', description: 'Symbol name or FQN when not querying by position.' },
          direction: {
            type: 'string',
            enum: ['incoming', 'outgoing', 'both'],
            description: 'Which call directions to compute (default "both").',
          },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum entries per direction (default 50, max 200).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Call Hierarchy'),
      async invoke(args, signal) {
        await host.ready();
        const direction = typeof args.direction === 'string' ? args.direction : 'both';
        const limit = clampLimit(args.limit, 50, 200);
        const target = await resolveTargetSym(host, args);
        if (target.error) return fail(target.error);
        const sym = target.sym;
        if (!sym) return fail('Call hierarchy requires a function, method, or class symbol.');

        const incoming: Array<{ caller: string; kind: string; file: string; line: number; column: number; preview: string }> = [];
        const outgoing: Array<{ callee: string; kind: string; file: string; line: number; column: number; callLine: number; preview: string }> = [];

        if (direction === 'incoming' || direction === 'both') {
          const candidateUris = host.candidateUris(sym.name);
          for (let i = 0; i < candidateUris.length && incoming.length < limit; i += 32) {
            if (signal.aborted) return fail('Request cancelled.');
            const batch = await Promise.all(
              candidateUris.slice(i, i + 32).map(async (u) => ({ uri: u, doc: await host.docAt(u) })),
            );
            for (const { uri: u, doc: candidate } of batch) {
              if (!candidate) continue;
              const calls = host.service.incomingCalls(candidate, sym);
              if (calls.length === 0) continue;
              const starts = buildLineStarts(candidate.src);
              for (const call of calls) {
                if (incoming.length >= limit) break;
                const pos = offsetToLineCol(starts, call.span.start);
                incoming.push({
                  caller: call.caller?.fqn ?? '<module>',
                  kind: call.caller?.kind ?? 'module',
                  file: host.displayPath(u),
                  ...pos,
                  preview: linePreview(candidate.src, starts, call.span.start),
                });
              }
            }
          }
        }

        if (direction === 'outgoing' || direction === 'both') {
          const declDoc = await host.docAt(sym.uri);
          if (declDoc) {
            const starts = buildLineStarts(declDoc.src);
            const cache = new Map<string, readonly number[]>();
            for (const call of host.service.outgoingCalls(declDoc, sym)) {
              if (outgoing.length >= limit) break;
              const targetLoc = await symLocation(host, call.callee, cache);
              const callPos = offsetToLineCol(starts, call.span.start);
              outgoing.push({
                callee: call.callee.fqn,
                kind: call.callee.kind,
                ...targetLoc,
                callLine: callPos.line,
                preview: linePreview(declDoc.src, starts, call.span.start),
              });
            }
          }
        }

        const otherMatches = await formatOtherMatches(host, target.otherMatches);
        return ok({
          symbol: sym.fqn,
          kind: sym.kind,
          incoming,
          outgoing,
          ...(otherMatches ? { otherMatches } : {}),
        });
      },
    },

    {
      name: 'openjs_type_hierarchy',
      title: 'Type Hierarchy',
      description: 'Return supertypes (extends/implements) and/or subtypes for a class or interface at file:line:column or by symbol name.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
          line: { type: 'integer', minimum: 1, description: '1-based line number.' },
          column: { type: 'integer', minimum: 1, description: '1-based column number (optional; snaps to declaration on the line when omitted).' },
          symbol: { type: 'string', description: 'Class or interface name/FQN when not querying by position.' },
          direction: {
            type: 'string',
            enum: ['supertypes', 'subtypes', 'both'],
            description: 'Which hierarchy directions to traverse (default "both").',
          },
          depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Maximum traversal depth (default 2, max 5).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Type Hierarchy'),
      async invoke(args, signal) {
        await host.ready();
        const direction = typeof args.direction === 'string' ? args.direction : 'both';
        const depth = clampLimit(args.depth, 2, 5);
        const target = await resolveTargetSym(host, args);
        if (target.error) return fail(target.error);
        const sym = target.sym;
        if (!sym) return fail('Type hierarchy requires a class or interface symbol.');

        const cache = new Map<string, readonly number[]>();
        const walkHierarchy = async (
          step: (s: Sym) => readonly Sym[],
        ): Promise<Array<{ name: string; fqn: string; kind: string; depth: number; file: string; line: number; column: number; isStub: boolean }> | null> => {
          const out: Array<{ name: string; fqn: string; kind: string; depth: number; file: string; line: number; column: number; isStub: boolean }> = [];
          const seen = new Set<string>([`${sym.uri}:${sym.fqn}`]);
          let frontier: Sym[] = [sym];
          for (let d = 1; d <= depth && frontier.length > 0; d++) {
            if (signal.aborted) return null;
            const next: Sym[] = [];
            for (const cur of frontier) {
              for (const rel of step(cur)) {
                const key = `${rel.uri}:${rel.fqn}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const loc = await symLocation(host, rel, cache);
                out.push({
                  name: rel.name,
                  fqn: rel.fqn,
                  kind: rel.kind,
                  depth: d,
                  ...loc,
                  isStub: host.isStub(rel.uri),
                });
                next.push(rel);
              }
            }
            frontier = next;
          }
          return out;
        };

        const directSupertypes = (s: Sym): Sym[] => {
          const out: Sym[] = [];
          for (const baseName of s.bases ?? []) {
            const base = host.index.findType(baseName);
            if (base) out.push(base);
          }
          return out;
        };

        const supertypes = (direction === 'supertypes' || direction === 'both')
          ? await walkHierarchy(directSupertypes)
          : [];
        if (supertypes === null) return fail('Request cancelled.');
        const subtypes = (direction === 'subtypes' || direction === 'both')
          ? await walkHierarchy((s) => host.index.subtypesOf(s))
          : [];
        if (subtypes === null) return fail('Request cancelled.');

        const otherMatches = await formatOtherMatches(host, target.otherMatches, cache);
        return ok({
          symbol: sym.fqn,
          kind: sym.kind,
          supertypes,
          subtypes,
          ...(otherMatches ? { otherMatches } : {}),
        });
      },
    },

    {
      name: 'openjs_module_graph',
      title: 'Module Graph',
      description: 'Return a file\'s resolved workspace imports and re-exports (dependencies), external/unresolved specifiers, and reverse importers/re-exporters (dependants), respecting tsconfig paths and ESM/CJS resolution.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
        },
        required: ['file'],
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Module Graph'),
      async invoke(args) {
        await host.ready();
        const file = typeof args.file === 'string' ? args.file.trim() : '';
        if (!file) return fail('Provide { file }.');
        const uri = host.resolveFileUri(file);
        if (!uri) return fail(`File not found in workspace: ${file}`);
        const doc = await host.docAt(uri);
        if (!doc) return fail(`Could not read file: ${file}`);

        // Group import and re-export bindings by module specifier
        const bySpec = new Map<string, { names: string[]; reExportedNames: string[]; isTypeOnly: boolean }>();
        const ensureSpec = (specifier: string) => {
          let entry = bySpec.get(specifier);
          if (!entry) {
            entry = { names: [], reExportedNames: [], isTypeOnly: true };
            bySpec.set(specifier, entry);
          }
          return entry;
        };
        for (const imp of doc.info.imports) {
          const entry = ensureSpec(imp.specifier);
          entry.names.push(imp.imported === imp.local ? imp.imported : `${imp.imported} as ${imp.local}`);
          if (!imp.isType) entry.isTypeOnly = false;
        }
        for (const exp of doc.info.exports) {
          if (!exp.specifier) continue;
          const entry = ensureSpec(exp.specifier);
          entry.reExportedNames.push(exp.local === exp.exported ? exp.exported : `${exp.local} as ${exp.exported}`);
          if (!exp.isType) entry.isTypeOnly = false;
        }
        if (doc.info.moduleRefs) {
          for (const ref of doc.info.moduleRefs) {
            const entry = ensureSpec(ref.specifier);
            entry.isTypeOnly = false;
          }
        }

        const imports = [...bySpec.entries()].map(([specifier, meta]) => {
          const resolved = host.index.resolveModule(doc.info, specifier)[0];
          return {
            specifier,
            resolvedFile: resolved ? host.displayPath(resolved.uri) : null,
            isStub: resolved ? host.isStub(resolved.uri) : false,
            external: !resolved || host.isStub(resolved.uri),
            importedNames: meta.names,
            reExportedNames: meta.reExportedNames,
            isTypeOnly: meta.isTypeOnly,
          };
        });

        const dependants: Array<{ file: string; specifiers: string[] }> = [];
        for (const candidate of host.index.files.values()) {
          if (candidate.uri === doc.uri || host.isStub(candidate.uri)) continue;
          const matchingSpecs = new Set<string>();
          for (const imp of candidate.imports) {
            if (host.index.resolveModule(candidate, imp.specifier).some((t) => t.uri === doc.uri)) {
              matchingSpecs.add(imp.specifier);
            }
          }
          for (const exp of candidate.exports) {
            if (exp.specifier && host.index.resolveModule(candidate, exp.specifier).some((t) => t.uri === doc.uri)) {
              matchingSpecs.add(exp.specifier);
            }
          }
          if (candidate.moduleRefs) {
            for (const ref of candidate.moduleRefs) {
              if (host.index.resolveModule(candidate, ref.specifier).some((t) => t.uri === doc.uri)) {
                matchingSpecs.add(ref.specifier);
              }
            }
          }
          if (matchingSpecs.size > 0) {
            dependants.push({
              file: host.displayPath(candidate.uri),
              specifiers: [...matchingSpecs],
            });
          }
        }
        dependants.sort((a, b) => a.file.localeCompare(b.file));

        return ok({
          file: host.displayPath(uri),
          moduleKey: doc.info.moduleKey,
          imports,
          dependants,
        });
      },
    },

    {
      name: 'openjs_list_tests',
      title: 'List Tests',
      description: 'Discover Vitest, Jest, and node:test suites and test cases via AST for a file or the whole workspace, plus companion source/test file pairing.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Optional workspace-relative or absolute file path. Omit to scan all test files in the workspace.' },
          query: { type: 'string', description: 'Optional case-insensitive substring filter on test or suite labels.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum tests to return (default 100, max 500).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('List Tests'),
      async invoke(args, signal) {
        await host.ready();
        const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;
        const query = typeof args.query === 'string' && args.query.trim() ? args.query.trim().toLowerCase() : undefined;
        const limit = clampLimit(args.limit, 100, 500);

        if (file) {
          const uri = host.resolveFileUri(file);
          if (!uri) return fail(`File not found in workspace: ${file}`);
          const doc = await host.docAt(uri);
          if (!doc) return fail(`Could not read file: ${file}`);
          const display = host.displayPath(uri);
          const starts = buildLineStarts(doc.src);
          const discovered = discoverTests(doc.program)
            .filter((t) => !query || t.id.toLowerCase().includes(query));
          const companions = companionPaths(display).filter((p) => Boolean(host.resolveFileUri(p)));
          return ok({
            file: display,
            isTestFile: isTestFilePath(display),
            companionFiles: companions,
            total: discovered.length,
            truncated: discovered.length > limit,
            tests: discovered.slice(0, limit).map((t) => ({
              id: t.id,
              label: t.label,
              kind: t.kind,
              parentId: t.parentId ?? null,
              line: offsetToLineCol(starts, t.start).line,
            })),
          });
        }

        const testUris = [...host.index.files.values()]
          .filter((f) => !host.isStub(f.uri) && isTestFilePath(f.relPath))
          .map((f) => f.uri)
          .sort();

        const results: Array<{ file: string; id: string; label: string; kind: 'suite' | 'test'; line: number }> = [];
        let total = 0;

        for (let i = 0; i < testUris.length; i += 32) {
          if (signal.aborted) return fail('Request cancelled.');
          const batch = await Promise.all(
            testUris.slice(i, i + 32).map(async (u) => ({ uri: u, doc: await host.docAt(u) })),
          );
          for (const { uri: u, doc } of batch) {
            if (!doc) continue;
            const display = host.displayPath(u);
            const starts = buildLineStarts(doc.src);
            for (const t of discoverTests(doc.program)) {
              if (query && !t.id.toLowerCase().includes(query)) continue;
              total++;
              if (results.length < limit) {
                results.push({
                  file: display,
                  id: t.id,
                  label: t.label,
                  kind: t.kind,
                  line: offsetToLineCol(starts, t.start).line,
                });
              }
            }
          }
        }

        return ok({
          testFiles: testUris.length,
          total,
          truncated: total > results.length,
          tests: results,
        });
      },
    },

    {
      name: 'openjs_rename_preview',
      title: 'Rename Preview',
      description: 'Dry-run a symbol rename across the workspace without modifying any files. Validates the new identifier, lists all edit locations, and reports potential name collisions.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Workspace-relative or absolute file path.' },
          line: { type: 'integer', minimum: 1, description: '1-based line number.' },
          column: { type: 'integer', minimum: 1, description: '1-based column number (optional; snaps to declaration on the line when omitted).' },
          symbol: { type: 'string', description: 'Symbol name or FQN when not querying by position.' },
          newName: { type: 'string', description: 'Proposed new identifier name.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum edit locations to return (default 200, max 500).' },
        },
        required: ['newName'],
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Rename Preview'),
      async invoke(args, signal) {
        await host.ready();
        const newName = typeof args.newName === 'string' ? args.newName.trim() : '';
        if (!newName || !VALID_IDENT_RE.test(newName) || RESERVED_WORDS.has(newName)) {
          return fail(`Invalid JavaScript/TypeScript identifier: ${newName || '(empty)'}`);
        }
        const limit = clampLimit(args.limit, 200, 500);
        const target = await resolveTargetSym(host, args);
        if (target.error) return fail(target.error);

        if (target.sym) {
          if (host.isStub(target.sym.uri)) {
            return fail(`Cannot rename built-in or external declaration: ${target.sym.fqn}`);
          }
          if (target.sym.name === 'default') {
            return fail('Cannot rename an anonymous default export.');
          }
        }

        const oldName = target.localName ?? target.sym?.name ?? '';
        if (oldName === newName) {
          return fail(`Symbol is already named "${newName}".`);
        }

        const res = await collectReferences(host, target, {
          includeDeclaration: true,
          includeTemplates: false,
          limit,
          signal,
        });
        if (res.cancelled) return fail('Request cancelled.');
        if (res.error) return fail(res.error);

        const warnings: string[] = [];
        if (target.localName && target.doc && target.offset !== undefined) {
          const locals = host.service.localsAt(target.doc, target.offset);
          if (locals.some((l) => l.name === newName)) {
            warnings.push(`Local binding "${newName}" already exists in scope.`);
          }
        } else if (target.sym) {
          const ownerFile = host.index.files.get(target.sym.uri);
          if (ownerFile) {
            if (target.sym.container) {
              const parent = ownerFile.symbols.find((s) => s.fqn === target.sym!.container);
              if (parent?.members?.some((m) => m.name === newName)) {
                warnings.push(`Member "${newName}" already exists on "${parent.name}".`);
              }
            } else if (ownerFile.symbols.some((s) => s.name === newName)) {
              warnings.push(`Symbol "${newName}" is already declared in ${host.displayPath(target.sym.uri)}.`);
            }
          }
        }

        const otherMatches = await formatOtherMatches(host, target.otherMatches);
        return ok({
          oldName,
          newName,
          kind: res.kind,
          fileCount: res.fileCount,
          totalEdits: res.total,
          truncated: res.truncated,
          warnings,
          edits: res.references,
          ...(otherMatches ? { otherMatches } : {}),
        });
      },
    },

    {
      name: 'openjs_find_unused',
      title: 'Find Unused & Dead Code',
      description: 'Audit a file or the whole workspace for unused exports (indicating whether used internally), unreferenced/orphan files, unused imports, unused or write-only locals, unused non-exported declarations, unused private class members, and unreachable code.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Optional workspace-relative or absolute file path. Omit to audit the entire workspace.' },
          includeExports: { type: 'boolean', description: 'Include unused exported symbols with 0 external references (default true).' },
          includeFiles: { type: 'boolean', description: 'Include unreferenced/orphan workspace files (default true when file is omitted).' },
          includeLocal: { type: 'boolean', description: 'Include single-file unused imports, variables, declarations, private members, and unreachable code (default true).' },
          ignoreTests: { type: 'boolean', description: 'Ignore imports from test files so exports and files used only in tests are surfaced with usedOnlyInTests: true (default false).' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum findings per category (default 100, max 500).' },
        },
        additionalProperties: false,
      },
      annotations: readOnlyAnnotations('Find Unused & Dead Code'),
      async invoke(args, signal) {
        await host.ready();
        const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;
        let fileUri: string | undefined;
        if (file) {
          fileUri = host.resolveFileUri(file);
          if (!fileUri) return fail(`File not found in workspace: ${file}`);
        }
        const result = await findWorkspaceUnused(host, {
          fileUri,
          includeExports: args.includeExports !== false,
          includeFiles: args.includeFiles !== false,
          includeLocal: args.includeLocal !== false,
          ignoreTests: args.ignoreTests === true,
          limit: clampLimit(args.limit, 100, 500),
          signal,
        });
        if (result.cancelled) return fail('Request cancelled.');
        return ok({
          filesScanned: result.filesScanned,
          totals: result.totals,
          truncated: result.truncated,
          unusedExports: result.unusedExports,
          unreferencedFiles: result.unreferencedFiles,
          localIssues: result.localIssues,
        });
      },
    },
  ];
}
