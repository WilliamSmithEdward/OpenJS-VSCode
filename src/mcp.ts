/**
 * Registers OpenJS's in-process loopback Streamable HTTP MCP server with
 * VS Code's `vscode.lm.registerMcpServerDefinitionProvider` API (VS Code 1.101+).
 *
 * Feature-detected at runtime so OpenJS continues to work cleanly on VS Code
 * 1.95 to 1.100 where `McpHttpServerDefinition` is absent.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import * as vscode from 'vscode';
import { globToRegExp, matchesAny } from './core/glob';
import { buildOpenJsTools, McpServer, type McpDiagnosticConfig, type McpToolHost } from './core/mcp';
import { extractPackageEntryPoints, extractPackageWorkspaces } from './core/unused';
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

export function createWorkspaceHost(workspace: Workspace): McpToolHost {
  const diagExcludeCache = new Map<string, RegExp[]>();
  const compiledDiagExcludes = (globs: string[]): RegExp[] => {
    const key = globs.join('\n');
    let compiled = diagExcludeCache.get(key);
    if (!compiled) {
      if (diagExcludeCache.size > 32) diagExcludeCache.clear();
      compiled = globs.map(globToRegExp);
      diagExcludeCache.set(key, compiled);
    }
    return compiled;
  };

  const displayPath = (uri: string): string => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length > 1 && !workspace.isStub(uri)) {
      try {
        const parsed = vscode.Uri.parse(uri);
        if (vscode.workspace.getWorkspaceFolder(parsed)) {
          return vscode.workspace.asRelativePath(parsed, true).replace(/\\/g, '/');
        }
      } catch {
        // fall through
      }
    }
    const info = workspace.index.files.get(uri);
    if (info?.relPath) return info.relPath;
    try {
      return workspace.relPathFor(vscode.Uri.parse(uri));
    } catch {
      return uri;
    }
  };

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

      // Direct match against indexed workspace files (supports exact URI, folder-prefixed path, or relPath).
      if (workspace.index.files.has(trimmed) && !workspace.isStub(trimmed)) {
        return trimmed;
      }
      const normInput = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
      const normLower = IS_WIN ? normInput.toLowerCase() : normInput;
      let fallbackRelMatch: string | undefined;
      for (const [uri, info] of workspace.index.files) {
        if (workspace.isStub(uri)) continue;
        const shown = displayPath(uri);
        const shownCmp = IS_WIN ? shown.toLowerCase() : shown;
        if (shownCmp === normLower) return uri;
        if (!fallbackRelMatch) {
          const relCmp = IS_WIN ? info.relPath.toLowerCase() : info.relPath;
          if (relCmp === normLower) fallbackRelMatch = uri;
        }
      }
      if (fallbackRelMatch) return fallbackRelMatch;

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
        // Support `<folderName>/<relPath>` in multi-root workspaces before falling back to each folder root.
        if (folders.length > 1) {
          const slash = normInput.indexOf('/');
          if (slash > 0) {
            const prefix = normInput.slice(0, slash);
            const rest = normInput.slice(slash + 1);
            const owner = folders.find((f) => (IS_WIN ? f.name.toLowerCase() === prefix.toLowerCase() : f.name === prefix));
            if (owner) {
              const joined = resolve(owner.uri.fsPath, rest);
              if (isWithinFolder(owner.uri.fsPath, joined) && !isSensitiveEnvPath(joined) && existsSync(joined)) {
                candidateFsPath = joined;
              }
            }
          }
        }
        if (!candidateFsPath) {
          for (const folder of folders) {
            const joined = resolve(folder.uri.fsPath, trimmed);
            if (isWithinFolder(folder.uri.fsPath, joined) && !isSensitiveEnvPath(joined) && existsSync(joined)) {
              candidateFsPath = joined;
              break;
            }
          }
        }
      }

      if (!candidateFsPath) return undefined;
      const canonicalCandidate = canonicalPath(candidateFsPath);
      if (isSensitiveEnvPath(candidateFsPath) || isSensitiveEnvPath(canonicalCandidate)) return undefined;
      const insideWorkspace = folders.some((f) => isWithinFolder(f.uri.fsPath, canonicalCandidate));
      if (!insideWorkspace) return undefined;

      const uri = vscode.Uri.file(candidateFsPath);
      const key = uri.toString();
      if (workspace.index.files.has(key) && !workspace.isStub(key)) return key;
      const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      if (openDoc && isJsTsDocument(openDoc)) return key;
      if (!JS_TS_RE.test(candidateFsPath) || !JS_TS_RE.test(canonicalCandidate) || workspace.isExcluded(uri)) return undefined;
      return existsSync(candidateFsPath) ? key : undefined;
    },
    displayPath,
    docAt: (uri) => workspace.docAt(uri),
    textAt: (uri) => workspace.textAt(uri),
    candidateUris: (word) => workspace.candidateUris(word),
    targetVersion(uri?: string): string | undefined {
      const scope = uri ? vscode.Uri.parse(uri) : undefined;
      const configured = vscode.workspace.getConfiguration('openjs.js', scope).get<string>('target', '').trim();
      return configured || undefined;
    },
    diagnosticConfig(uri: string): McpDiagnosticConfig {
      const parsed = vscode.Uri.parse(uri);
      const cfg = vscode.workspace.getConfiguration('openjs.diagnostics', parsed);
      const enabled = cfg.get<boolean>('enable', true);
      const exclude = compiledDiagExcludes(cfg.get<string[]>('exclude', []));
      const rel = vscode.workspace.asRelativePath(parsed, false);
      const excluded = matchesAny(rel, exclude);
      const problems = cfg.get<boolean>('problems', true);
      const severity = cfg.get<Record<string, string>>('severity', {});
      const target = vscode.workspace.getConfiguration('openjs.js', parsed).get<string>('target', '').trim() || undefined;
      return { enabled, excluded, problems, severity, target };
    },
    stimulusControllerRefs: (controller) => workspace.stimulusControllerRefs(controller),
    stimulusActionRefs: (controller, method) => workspace.stimulusActionRefs(controller, method),
    stimulusTargetRefs: (controller, targetName) => workspace.stimulusTargetRefs(controller, targetName),
    envKeyNames: () => workspace.envKeyNames(),
    packageEntryPaths(): readonly string[] {
      const entries: string[] = [];
      let subPackagesScanned = 0;
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const rootFs = folder.uri.fsPath;
        const pkgPath = join(rootFs, 'package.json');
        if (!existsSync(pkgPath)) continue;
        let rootText: string;
        try {
          rootText = readFileSync(pkgPath, 'utf8');
        } catch {
          continue;
        }
        entries.push(...extractPackageEntryPoints(rootText));

        // Expand monorepo `workspaces` patterns (e.g. `packages/*`, `apps/web`)
        for (const pat of extractPackageWorkspaces(rootText).slice(0, 50)) {
          if (subPackagesScanned >= 200) break;
          if (pat.endsWith('/*') && !pat.slice(0, -2).includes('*')) {
            const baseRel = pat.slice(0, -2);
            const parentDir = resolve(rootFs, baseRel);
            if (!isWithinFolder(rootFs, parentDir) || !existsSync(parentDir)) continue;
            try {
              for (const dirent of readdirSync(parentDir, { withFileTypes: true })) {
                if (subPackagesScanned >= 200) break;
                if (!dirent.isDirectory() || dirent.name.startsWith('.') || dirent.name === 'node_modules') continue;
                const subPkg = join(parentDir, dirent.name, 'package.json');
                if (!existsSync(subPkg) || !isWithinFolder(rootFs, subPkg)) continue;
                subPackagesScanned++;
                try {
                  entries.push(...extractPackageEntryPoints(readFileSync(subPkg, 'utf8'), `${baseRel}/${dirent.name}`));
                } catch {
                  // ignore unreadable sub-package package.json
                }
              }
            } catch {
              // ignore unreadable workspace directory
            }
          } else if (!pat.includes('*')) {
            const subPkg = resolve(rootFs, pat, 'package.json');
            if (!existsSync(subPkg) || !isWithinFolder(rootFs, subPkg)) continue;
            subPackagesScanned++;
            try {
              entries.push(...extractPackageEntryPoints(readFileSync(subPkg, 'utf8'), pat));
            } catch {
              // ignore unreadable sub-package package.json
            }
          }
        }
      }
      return entries;
    },
  };
}

function isMcpEnabled(): boolean {
  return vscode.workspace.getConfiguration('openjs.mcp').get<boolean>('enabled', true);
}

export interface McpRegistration {
  disposables: vscode.Disposable[];
  endpoint(): Promise<{ url: string; token: string } | undefined>;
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
): McpRegistration {
  const runtime = vscode as unknown as VscodeMcpRuntime;
  const register = runtime.lm?.registerMcpServerDefinitionProvider;
  let McpHttpServerDefinition: McpHttpServerDefinitionCtor | undefined;
  try {
    McpHttpServerDefinition = runtime.McpHttpServerDefinition;
  } catch {
    McpHttpServerDefinition = undefined;
  }
  if (typeof register !== 'function' || typeof McpHttpServerDefinition !== 'function') {
    return { disposables: [], endpoint: async () => undefined };
  }

  const tools = buildOpenJsTools(createWorkspaceHost(workspace));
  const changed = new vscode.EventEmitter<void>();
  let serverPromise: Promise<McpServer> | undefined;
  let liveServer: McpServer | undefined;
  let serverGen = 0;
  let disposed = false;

  const stopServer = (): void => {
    serverGen++;
    liveServer?.dispose();
    liveServer = undefined;
    serverPromise = undefined;
  };

  const ensureServer = async (): Promise<McpServer> => {
    if (liveServer) {
      if (liveServer.listening) return liveServer;
      liveServer.dispose();
      liveServer = undefined;
      serverPromise = undefined;
    }
    if (!serverPromise) {
      const gen = serverGen;
      serverPromise = McpServer.start({
        tools,
        version,
        log: (line) => log.info(line),
      }).then((started) => {
        if (disposed || gen !== serverGen || !isMcpEnabled()) {
          started.dispose();
          throw new Error('OpenJS MCP server stopped during startup');
        }
        liveServer = started;
        log.info(`OpenJS MCP server listening on 127.0.0.1:${started.port}`);
        return started;
      }).catch((err) => {
        if (gen === serverGen) serverPromise = undefined;
        throw err;
      });
    }
    return serverPromise;
  };

  const makeDefinition = (server: McpServer): unknown =>
    new McpHttpServerDefinition!(
      vscode.l10n.t('OpenJS'),
      vscode.Uri.parse(server.url),
      { Authorization: `Bearer ${server.token}` },
      `${version}+${server.port}`,
    );

  const providerDisposable = register.call(runtime.lm, OPENJS_MCP_PROVIDER_ID, {
    onDidChangeMcpServerDefinitions: changed.event,
    async provideMcpServerDefinitions(): Promise<unknown[]> {
      if (disposed || !isMcpEnabled()) {
        stopServer();
        return [];
      }
      const server = await ensureServer();
      return [makeDefinition(server)];
    },
    async resolveMcpServerDefinition(): Promise<unknown> {
      if (disposed || !isMcpEnabled()) {
        stopServer();
        return undefined;
      }
      const server = await ensureServer();
      return makeDefinition(server);
    },
  });

  const configDisposable = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('openjs.mcp.enabled')) {
      if (!isMcpEnabled()) stopServer();
      changed.fire();
    }
  });

  return {
    disposables: [
      changed,
      configDisposable,
      providerDisposable,
      new vscode.Disposable(() => {
        disposed = true;
        stopServer();
      }),
    ],
    async endpoint(): Promise<{ url: string; token: string } | undefined> {
      if (disposed || !isMcpEnabled()) return undefined;
      const server = await ensureServer();
      return { url: server.url, token: server.token };
    },
  };
}
