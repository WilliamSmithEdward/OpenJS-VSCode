/**
 * Registers OpenJS's in-process loopback Streamable HTTP MCP server with
 * VS Code's `vscode.lm.registerMcpServerDefinitionProvider` API (VS Code 1.101+).
 *
 * Feature-detected at runtime so OpenJS continues to work cleanly on VS Code
 * 1.95 to 1.100 where `McpHttpServerDefinition` is absent.
 */
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import * as vscode from 'vscode';
import { buildOpenJsTools, McpServer, type McpToolHost } from './core/mcp';
import { isJsTsDocument, type Workspace } from './workspace';

export const OPENJS_MCP_PROVIDER_ID = 'openjs.mcp';
const JS_TS_RE = /\.[cm]?[jt]sx?$/i;
const IS_WIN = process.platform === 'win32';

interface McpHttpServerDefinitionCtor {
  new (
    label: string,
    uri: vscode.Uri,
    headers?: Record<string, string>,
    version?: string,
  ): unknown;
}

interface McpServerDefinitionProviderLike {
  onDidChangeMcpServerDefinitions?: vscode.Event<void>;
  provideMcpServerDefinitions(token: vscode.CancellationToken): Promise<unknown[]> | unknown[];
  resolveMcpServerDefinition?(server: unknown, token: vscode.CancellationToken): Promise<unknown> | unknown;
}

interface VscodeMcpRuntime {
  McpHttpServerDefinition?: McpHttpServerDefinitionCtor;
  lm?: {
    registerMcpServerDefinitionProvider?: (
      id: string,
      provider: McpServerDefinitionProviderLike,
    ) => vscode.Disposable;
  };
}

function canonicalPath(fsPath: string): string {
  try {
    return realpathSync(fsPath);
  } catch {
    return resolve(fsPath);
  }
}

function isWithinFolder(folderFsPath: string, candidateFsPath: string): boolean {
  const base = canonicalPath(folderFsPath);
  const target = canonicalPath(candidateFsPath);
  const rel = IS_WIN
    ? relative(base.toLowerCase(), target.toLowerCase())
    : relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isSensitiveEnvPath(fsPath: string): boolean {
  const base = fsPath.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  return base === '.env' || base.startsWith('.env.');
}

function createWorkspaceHost(workspace: Workspace): McpToolHost {
  return {
    index: workspace.index,
    service: workspace.service,
    ready: () => workspace.ready,
    workspaceFolders: () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    counts: () => workspace.counts(),
    isStub: (uri) => workspace.isStub(uri),
    resolveFileUri(filePath: string): string | undefined {
      const trimmed = filePath.trim();
      if (!trimmed) return undefined;

      // Direct match against indexed workspace files (supports exact URI or relative path).
      if (workspace.index.files.has(trimmed) && !workspace.isStub(trimmed)) {
        return trimmed;
      }
      const normInput = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
      const normLower = IS_WIN ? normInput.toLowerCase() : normInput;
      for (const [uri, info] of workspace.index.files) {
        if (workspace.isStub(uri)) continue;
        const rel = IS_WIN ? info.relPath.toLowerCase() : info.relPath;
        if (rel === normLower) return uri;
      }

      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length === 0) return undefined;

      let candidateFsPath: string | undefined;
      if (trimmed.startsWith('file://')) {
        try {
          candidateFsPath = vscode.Uri.parse(trimmed).fsPath;
        } catch {
          return undefined;
        }
      } else if (isAbsolute(trimmed)) {
        candidateFsPath = resolve(trimmed);
      } else {
        for (const folder of folders) {
          const joined = resolve(folder.uri.fsPath, trimmed);
          if (isWithinFolder(folder.uri.fsPath, joined) && !isSensitiveEnvPath(joined) && existsSync(joined)) {
            candidateFsPath = joined;
            break;
          }
        }
      }

      if (!candidateFsPath || isSensitiveEnvPath(candidateFsPath)) return undefined;
      const insideWorkspace = folders.some((f) => isWithinFolder(f.uri.fsPath, candidateFsPath!));
      if (!insideWorkspace) return undefined;

      const uri = vscode.Uri.file(candidateFsPath);
      const key = uri.toString();
      if (workspace.index.files.has(key) && !workspace.isStub(key)) return key;
      const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      if (openDoc && isJsTsDocument(openDoc)) return key;
      if (!JS_TS_RE.test(candidateFsPath) || workspace.isExcluded(uri)) return undefined;
      return existsSync(candidateFsPath) ? key : undefined;
    },
    displayPath(uri: string): string {
      const info = workspace.index.files.get(uri);
      if (info?.relPath) return info.relPath;
      try {
        return workspace.relPathFor(vscode.Uri.parse(uri));
      } catch {
        return uri;
      }
    },
    docAt: (uri) => workspace.docAt(uri),
    textAt: (uri) => workspace.textAt(uri),
    candidateUris: (word) => workspace.candidateUris(word),
    targetVersion(): string | undefined {
      const configured = vscode.workspace.getConfiguration('openjs.js').get<string>('target', '').trim();
      return configured || undefined;
    },
    stimulusControllerRefs: (controller) => workspace.stimulusControllerRefs(controller),
    stimulusActionRefs: (controller, method) => workspace.stimulusActionRefs(controller, method),
    stimulusTargetRefs: (controller, targetName) => workspace.stimulusTargetRefs(controller, targetName),
    envKeyNames: () => workspace.envKeyNames(),
  };
}

function isMcpEnabled(): boolean {
  return vscode.workspace.getConfiguration('openjs.mcp').get<boolean>('enabled', true);
}

/**
 * Registers the `openjs.mcp` MCP server definition provider when supported by
 * the host VS Code version. The loopback server starts lazily on first
 * discovery and shuts down cleanly on disable or extension deactivation.
 */
export function registerMcp(
  workspace: Workspace,
  version: string,
  log: vscode.LogOutputChannel,
): vscode.Disposable[] {
  const runtime = vscode as unknown as VscodeMcpRuntime;
  const register = runtime.lm?.registerMcpServerDefinitionProvider;
  let McpHttpServerDefinition: McpHttpServerDefinitionCtor | undefined;
  try {
    McpHttpServerDefinition = runtime.McpHttpServerDefinition;
  } catch {
    McpHttpServerDefinition = undefined;
  }
  if (typeof register !== 'function' || typeof McpHttpServerDefinition !== 'function') {
    return [];
  }

  const tools = buildOpenJsTools(createWorkspaceHost(workspace));
  const changed = new vscode.EventEmitter<void>();
  let serverPromise: Promise<McpServer> | undefined;
  let liveServer: McpServer | undefined;
  let disposed = false;

  const stopServer = (): void => {
    liveServer?.dispose();
    liveServer = undefined;
    serverPromise = undefined;
  };

  const ensureServer = async (): Promise<McpServer> => {
    if (liveServer) return liveServer;
    if (!serverPromise) {
      serverPromise = McpServer.start({
        tools,
        version,
        log: (line) => log.info(line),
      }).then((started) => {
        if (disposed || !isMcpEnabled()) {
          started.dispose();
          throw new Error('OpenJS MCP server stopped during startup');
        }
        liveServer = started;
        log.info(`OpenJS MCP server listening on 127.0.0.1:${started.port}`);
        return started;
      }).catch((err) => {
        serverPromise = undefined;
        throw err;
      });
    }
    return serverPromise;
  };

  const providerDisposable = register.call(runtime.lm, OPENJS_MCP_PROVIDER_ID, {
    onDidChangeMcpServerDefinitions: changed.event,
    async provideMcpServerDefinitions(): Promise<unknown[]> {
      if (disposed || !isMcpEnabled()) {
        stopServer();
        return [];
      }
      const server = await ensureServer();
      return [
        new McpHttpServerDefinition(
          vscode.l10n.t('OpenJS'),
          vscode.Uri.parse(server.url),
          { Authorization: `Bearer ${server.token}` },
          version,
        ),
      ];
    },
    resolveMcpServerDefinition(server: unknown): unknown {
      return server;
    },
  });

  const configDisposable = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('openjs.mcp.enabled')) {
      if (!isMcpEnabled()) stopServer();
      changed.fire();
    }
  });

  return [
    changed,
    configDisposable,
    providerDisposable,
    new vscode.Disposable(() => {
      disposed = true;
      stopServer();
    }),
  ];
}
