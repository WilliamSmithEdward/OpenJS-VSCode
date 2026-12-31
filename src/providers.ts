/**
 * Thin VS Code language provider adapters backed by the pure core `Service`.
 */
import * as vscode from 'vscode';
import { pathAt, type JsxElement } from './core/ast';
import { codeActions, fixAll, organizeImports } from './core/actions';
import { check as runChecks, type Problem } from './core/checks';
import { compileErrors } from './core/compile';
import { format as builtinFormat } from './core/format';
import { frameworkKeyAt } from './core/frameworks';
import { globToRegExp, matchesAny } from './core/glob';
import { folds, importLinks, selections, todos } from './core/ranges';
import {
  formatSignature, openDoc, TOKEN_MODIFIERS, TOKEN_TYPES,
  type Doc, type SemanticTokenInfo,
} from './core/service';
import { scanStimulusTemplate, stimulusIdentifier } from './core/stimulus';
import type { Sym, SymKind } from './core/symbols';
import { findWorkspaceUnused } from './core/unused';
import { versionErrors } from './core/versions';
import { createWorkspaceHost } from './mcp';
import type { Tools } from './tools';
import { isJsTsDocument, rangeOf, type Workspace } from './workspace';

const WORKSPACE_CHECK_DELAY_MS = 1500;
const WORKSPACE_CHECK_SLICE_MS = 16;

const SEVERITIES = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

const TAGS = {
  unnecessary: vscode.DiagnosticTag.Unnecessary,
  deprecated: vscode.DiagnosticTag.Deprecated,
};

export const SELECTOR: vscode.DocumentSelector = [
  { language: 'javascript' },
  { language: 'javascriptreact' },
  { language: 'typescript' },
  { language: 'typescriptreact' },
  { pattern: '**/*.{mjs,cjs,mts,cts}' },
];

const LEGEND = new vscode.SemanticTokensLegend([...TOKEN_TYPES], [...TOKEN_MODIFIERS]);
const DIAGNOSTIC_DELAY_MS = 200;

const FOLDS = {
  comment: vscode.FoldingRangeKind.Comment,
  imports: vscode.FoldingRangeKind.Imports,
  region: vscode.FoldingRangeKind.Region,
};

const KINDS: Record<SymKind | 'keyword', [vscode.SymbolKind, vscode.CompletionItemKind]> = {
  module: [vscode.SymbolKind.Module, vscode.CompletionItemKind.Module],
  class: [vscode.SymbolKind.Class, vscode.CompletionItemKind.Class],
  interface: [vscode.SymbolKind.Interface, vscode.CompletionItemKind.Interface],
  typeAlias: [vscode.SymbolKind.TypeParameter, vscode.CompletionItemKind.Interface],
  enum: [vscode.SymbolKind.Enum, vscode.CompletionItemKind.Enum],
  enumMember: [vscode.SymbolKind.EnumMember, vscode.CompletionItemKind.EnumMember],
  namespace: [vscode.SymbolKind.Namespace, vscode.CompletionItemKind.Module],
  function: [vscode.SymbolKind.Function, vscode.CompletionItemKind.Function],
  method: [vscode.SymbolKind.Method, vscode.CompletionItemKind.Method],
  property: [vscode.SymbolKind.Property, vscode.CompletionItemKind.Property],
  variable: [vscode.SymbolKind.Variable, vscode.CompletionItemKind.Variable],
  constant: [vscode.SymbolKind.Constant, vscode.CompletionItemKind.Constant],
  keyword: [vscode.SymbolKind.Key, vscode.CompletionItemKind.Keyword],
};

class CountLens extends vscode.CodeLens {
  constructor(
    range: vscode.Range,
    readonly document: vscode.TextDocument,
    readonly kind: 'references' | 'implementations' | 'overrides',
    readonly sym: Sym,
  ) {
    super(range);
  }
}

function formatDocBody(
  summary?: string,
  notes?: Sym['notes'],
  deprecated?: boolean,
  docsUrl?: string,
): string {
  const parts: string[] = [];
  if (deprecated) {
    parts.push(`**${vscode.l10n.t('Deprecated.')}**${typeof notes?.deprecated === 'string' ? ` ${notes.deprecated}` : ''}`);
  }
  if (summary) {
    parts.push(summary);
  }
  const params = Object.entries(notes?.params ?? {});
  if (params.length > 0) {
    parts.push(`${vscode.l10n.t('Parameters:')}  \n${params.map(([name, text]) => `\`${name}\` ${text}`).join('  \n')}`);
  }
  if (notes?.returns) {
    parts.push(`${vscode.l10n.t('Returns:')}  \n${notes.returns}`);
  }
  if (notes?.throws?.length) {
    parts.push(`${vscode.l10n.t('Exceptions:')}  \n${notes.throws.map((t) => `\`${t.type}\`${t.text ? ` ${t.text}` : ''}`).join('  \n')}`);
  }
  if (notes?.examples?.length) {
    for (const ex of notes.examples) {
      const fenced = ex.startsWith('```') ? ex : `\`\`\`ts\n${ex}\n\`\`\``;
      parts.push(`${vscode.l10n.t('Example:')}  \n${fenced}`);
    }
  }
  if (notes?.see?.length) {
    const seeItems = notes.see.map((s) => (/^https?:\/\//i.test(s) ? `[${s}](${s})` : `\`${s}\``)).join(', ');
    parts.push(`${vscode.l10n.t('See:')} ${seeItems}`);
  }
  if (docsUrl) {
    parts.push(`[${vscode.l10n.t('Documentation')}](${docsUrl})`);
  }
  return parts.join('\n\n');
}

function formatQuickInfo(
  signature: string,
  summary?: string,
  notes?: Sym['notes'],
  deprecated?: boolean,
  docsUrl?: string,
): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendCodeblock(signature, 'typescript');
  const body = formatDocBody(summary, notes, deprecated, docsUrl);
  if (body) md.appendMarkdown(body);
  return md;
}

function encodeSemanticTokens(doc: Doc, tokens: readonly SemanticTokenInfo[]): vscode.SemanticTokens {
  const builder = new vscode.SemanticTokensBuilder(LEGEND);
  for (const t of tokens) {
    const range = rangeOf(doc, { start: t.start, end: t.start + t.length });
    if (range.start.line === range.end.line) {
      builder.push(
        range.start.line,
        range.start.character,
        t.length,
        TOKEN_TYPES.indexOf(t.type),
        t.modifiers.reduce((mask, mod) => mask | (1 << TOKEN_MODIFIERS.indexOf(mod)), 0),
      );
    }
  }
  return builder.build();
}

export function registerTodos(workspace: Workspace): { disposables: vscode.Disposable[]; shown: ReadonlyMap<string, vscode.Range[]> } {
  const shown = new Map<string, vscode.Range[]>();
  const todoTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const style = vscode.window.createTextEditorDecorationType({
    color: new vscode.ThemeColor('openjs.todoForeground'),
    fontWeight: 'bold',
    overviewRulerColor: new vscode.ThemeColor('openjs.todoForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Right,
  });

  const refresh = (editor: vscode.TextEditor): void => {
    if (!isJsTsDocument(editor.document) || editor.document.isClosed || !workspace.isIndexable(editor.document.uri)) return;
    const keywords = vscode.workspace.getConfiguration('openjs.todo', editor.document.uri)
      .get<string[]>('keywords', ['TODO', 'FIXME', 'HACK', 'XXX', 'BUG']);
    const doc = workspace.doc(editor.document);
    const ranges = todos(doc, keywords).map((s) => rangeOf(doc, s));
    editor.setDecorations(style, ranges);
    shown.set(editor.document.uri.toString(), ranges);
  };

  vscode.window.visibleTextEditors.forEach(refresh);
  return {
    shown,
    disposables: [
      style,
      {
        dispose: () => {
          todoTimers.forEach((t) => clearTimeout(t));
          todoTimers.clear();
          shown.clear();
        },
      },
      vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(refresh)),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (!isJsTsDocument(event.document) || !workspace.isIndexable(event.document.uri)) return;
        const key = event.document.uri.toString();
        clearTimeout(todoTimers.get(key));
        todoTimers.set(key, setTimeout(() => {
          todoTimers.delete(key);
          for (const editor of vscode.window.visibleTextEditors) {
            if (editor.document === event.document) refresh(editor);
          }
        }, 150));
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        const key = doc.uri.toString();
        clearTimeout(todoTimers.get(key));
        todoTimers.delete(key);
        shown.delete(key);
      }),
    ],
  };
}

export function registerProviders(workspace: Workspace, tools: Tools): vscode.Disposable[] {
  const { service, index } = workspace;
  const diagnostics = vscode.languages.createDiagnosticCollection('openjs');
  const lensesChanged = new vscode.EventEmitter<void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const docCheckGen = new Map<string, number>();
  let docCheckSeq = 0;
  const cachedProblems = new Map<string, Problem[]>();
  const diagExcludes = new Map<string, RegExp[]>();
  const callables = new WeakMap<vscode.CallHierarchyItem, Sym>();
  let wsCheckTimer: ReturnType<typeof setTimeout> | undefined;
  let lensTimer: ReturnType<typeof setTimeout> | undefined;
  let wsCheckGen = 0;

  const scheduleLensRefresh = (): void => {
    if (workspace.indexing) return;
    clearTimeout(lensTimer);
    lensTimer = setTimeout(() => {
      lensTimer = undefined;
      lensesChanged.fire();
    }, 750);
  };

  const compiledDiagExcludes = (globs: readonly string[]): RegExp[] => {
    const key = globs.join('\n');
    let compiled = diagExcludes.get(key);
    if (!compiled) {
      compiled = globs.map(globToRegExp);
      diagExcludes.set(key, compiled);
    }
    return compiled;
  };

  const locationOf = async (sym: Sym): Promise<vscode.Location | undefined> => {
    const text = await workspace.textAt(sym.uri);
    return text ? new vscode.Location(vscode.Uri.parse(sym.uri), rangeOf(text, { start: sym.nameStart, end: sym.nameEnd })) : undefined;
  };

  const hierarchyItem = async (sym: Sym): Promise<vscode.TypeHierarchyItem | undefined> => {
    const text = await workspace.textAt(sym.uri);
    if (!text) return undefined;
    return new vscode.TypeHierarchyItem(
      KINDS[sym.kind][0],
      sym.name,
      sym.fqn,
      vscode.Uri.parse(sym.uri),
      rangeOf(text, { start: sym.start, end: sym.end }),
      rangeOf(text, { start: sym.nameStart, end: sym.nameEnd }),
    );
  };

  const callItem = (doc: Doc, sym?: Sym): vscode.CallHierarchyItem => {
    if (!sym) {
      const range = new vscode.Range(0, 0, 0, 0);
      return new vscode.CallHierarchyItem(vscode.SymbolKind.File, doc.info.relPath || doc.uri, '', vscode.Uri.parse(doc.uri), range, range);
    }
    const item = new vscode.CallHierarchyItem(
      KINDS[sym.kind][0],
      sym.name,
      sym.container ?? '',
      vscode.Uri.parse(sym.uri),
      rangeOf(doc, { start: sym.start, end: sym.end }),
      rangeOf(doc, { start: sym.nameStart, end: sym.nameEnd }),
    );
    callables.set(item, sym);
    return item;
  };

  const buildDiagnostics = (doc: Doc, uri: vscode.Uri): { items: vscode.Diagnostic[]; problems: Problem[] } => {
    const cfg = vscode.workspace.getConfiguration('openjs.diagnostics', uri);
    const items: vscode.Diagnostic[] = [];
    for (const err of doc.errors) {
      const diag = new vscode.Diagnostic(rangeOf(doc, err), err.message, vscode.DiagnosticSeverity.Error);
      diag.source = 'OpenJS';
      diag.code = 'syntax-error';
      items.push(diag);
    }
    const problems: Problem[] = [];
    if (doc.errors.length === 0 && !doc.tooDeep) {
      for (const err of compileErrors(doc.program)) {
        const diag = new vscode.Diagnostic(rangeOf(doc, err), err.message, vscode.DiagnosticSeverity.Error);
        diag.source = 'OpenJS';
        diag.code = 'compile-error';
        items.push(diag);
      }
      const target = vscode.workspace.getConfiguration('openjs.js', uri).get<string>('target', '').trim()
        || index.tsconfig.target;
      if (target) {
        for (const err of versionErrors(doc.program, target)) {
          const diag = new vscode.Diagnostic(rangeOf(doc, err), err.message, vscode.DiagnosticSeverity.Error);
          diag.source = 'OpenJS';
          diag.code = 'es-version';
          items.push(diag);
        }
      }
      if (cfg.get<boolean>('problems', true)) {
        const overrides = cfg.get<Record<string, string>>('severity', {});
        for (const p of runChecks(doc, service)) {
          const sevSetting = overrides[p.code];
          if (sevSetting === 'off') continue;
          problems.push(p);
          const sev = sevSetting && sevSetting in SEVERITIES
            ? SEVERITIES[sevSetting as keyof typeof SEVERITIES]
            : SEVERITIES[p.severity];
          const diag = new vscode.Diagnostic(rangeOf(doc, p), p.message, sev);
          diag.source = 'OpenJS';
          diag.code = p.code;
          if (p.tag) diag.tags = [TAGS[p.tag]];
          items.push(diag);
        }
      }
    }
    return { items, problems };
  };

  const checkDocument = (document: vscode.TextDocument): void => {
    if (document.isClosed || !isJsTsDocument(document)) return;
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.delete(key);
    docCheckGen.set(key, ++docCheckSeq);
    if (!workspace.isIndexable(document.uri)) {
      diagnostics.delete(document.uri);
      cachedProblems.delete(key);
      return;
    }
    const cfg = vscode.workspace.getConfiguration('openjs.diagnostics', document.uri);
    if (!cfg.get<boolean>('enable', true)) {
      diagnostics.delete(document.uri);
      cachedProblems.delete(key);
      return;
    }
    const exclude = compiledDiagExcludes(cfg.get<string[]>('exclude', []));
    if (matchesAny(vscode.workspace.asRelativePath(document.uri, false), exclude)) {
      diagnostics.delete(document.uri);
      cachedProblems.delete(key);
      return;
    }
    const doc = workspace.doc(document);
    const { items, problems } = buildDiagnostics(doc, document.uri);
    cachedProblems.set(key, problems);
    diagnostics.set(document.uri, items);
  };

  /** Background 16ms-sliced workspace diagnostic sweep when `openjs.diagnostics.scope` is `"workspace"`. */
  const scheduleWorkspaceCheck = (): void => {
    clearTimeout(wsCheckTimer);
    const cfg = vscode.workspace.getConfiguration('openjs.diagnostics');
    if (!cfg.get<boolean>('enable', true) || cfg.get<string>('scope', 'open') !== 'workspace') return;
    const gen = ++wsCheckGen;
    wsCheckTimer = setTimeout(async () => {
      const exclude = compiledDiagExcludes(cfg.get<string[]>('exclude', []));
      const uris = [...index.files.keys()].filter((u) => !workspace.isStub(u));
      const activeUris = new Set(uris);
      for (const staleKey of [...cachedProblems.keys()]) {
        if (!activeUris.has(staleKey)) {
          cachedProblems.delete(staleKey);
          diagnostics.delete(vscode.Uri.parse(staleKey));
        }
      }
      let sliceStart = Date.now();
      for (const uriStr of uris) {
        if (gen !== wsCheckGen) return;
        const uri = vscode.Uri.parse(uriStr);
        if (matchesAny(vscode.workspace.asRelativePath(uri, false), exclude)) continue;
        const beforeGen = docCheckGen.get(uriStr) ?? 0;
        const doc = await workspace.docAt(uriStr);
        if (!doc || gen !== wsCheckGen) continue;
        if ((docCheckGen.get(uriStr) ?? 0) !== beforeGen || timers.has(uriStr)) continue;
        const { items, problems } = buildDiagnostics(doc, uri);
        cachedProblems.set(uriStr, problems);
        diagnostics.set(uri, items);
        if (Date.now() - sliceStart >= WORKSPACE_CHECK_SLICE_MS) {
          await new Promise<void>((r) => setTimeout(r, 0));
          sliceStart = Date.now();
        }
      }
    }, WORKSPACE_CHECK_DELAY_MS);
  };

  const scheduleCheck = (document: vscode.TextDocument): void => {
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      checkDocument(document);
    }, DIAGNOSTIC_DELAY_MS));
  };

  const referencesForSym = async (sym: Sym, includeDeclaration = false): Promise<vscode.Location[]> => {
    const locations: vscode.Location[] = [];
    const ownerInfo = index.files.get(sym.uri);
    const controllerId = ownerInfo && !ownerInfo.isDts ? stimulusIdentifier(ownerInfo.relPath) : undefined;

    if (sym.name === 'default') {
      // For anonymous default exports (`export default class extends Controller`),
      // count default imports of this module rather than literal occurrences of `default`.
      if (ownerInfo) {
        for (const file of index.files.values()) {
          if (file.uri === sym.uri || file.isDts) continue;
          for (const imp of file.imports) {
            if (imp.imported !== 'default') continue;
            const resolved = index.resolveModule(file, imp.specifier);
            if (resolved.some((f) => f.uri === sym.uri)) {
              const text = await workspace.textAt(file.uri);
              if (text) {
                locations.push(new vscode.Location(vscode.Uri.parse(file.uri), rangeOf(text, { start: imp.start, end: imp.end })));
              }
            }
          }
        }
      }
      if (includeDeclaration) {
        const loc = await locationOf(sym);
        if (loc) locations.push(loc);
      }
    } else {
      const candidateUris = workspace.candidateUris(sym.name);
      for (let i = 0; i < candidateUris.length; i += 32) {
        const docs = await Promise.all(candidateUris.slice(i, i + 32).map(async (uri) => ({ uri, doc: await workspace.docAt(uri) })));
        for (const { uri, doc: candidate } of docs) {
          if (!candidate) continue;
          for (const r of service.referencesInDoc(candidate, sym.name)) {
            if (!includeDeclaration && uri === sym.uri && r.start === sym.nameStart && r.end === sym.nameEnd) {
              continue;
            }
            locations.push(new vscode.Location(vscode.Uri.parse(uri), rangeOf(candidate, r)));
          }
        }
      }
    }

    if (controllerId) {
      const templateRefs = sym.kind === 'class'
        ? workspace.stimulusControllerRefs(controllerId)
        : sym.kind === 'method'
          ? workspace.stimulusActionRefs(controllerId, sym.name)
          : sym.kind === 'property' && sym.name === 'targets'
            ? workspace.stimulusTargetRefs(controllerId)
            : [];
      for (const ref of templateRefs) {
        const text = await workspace.textAt(ref.uri);
        if (text) {
          locations.push(new vscode.Location(vscode.Uri.parse(ref.uri), rangeOf(text, ref)));
        }
      }
    }

    return locations;
  };

  const allReferences = async (
    document: vscode.TextDocument,
    position: vscode.Position,
    includeDeclaration = true,
  ): Promise<vscode.Location[]> => {
    const doc = workspace.doc(document);
    const offset = document.offsetAt(position);
    const resolved = service.resolve(doc, offset);
    if (!resolved) return [];

    if (resolved.local) {
      return service.referencesInDoc(doc, resolved.local.name, resolved.local.scopeNode)
        .filter((r) => includeDeclaration || r.start !== resolved.local!.start || r.end !== resolved.local!.end)
        .map((r) => new vscode.Location(document.uri, rangeOf(doc, r)));
    }
    const sym = resolved.syms[0];
    if (!sym) return [];
    return referencesForSym(sym, includeDeclaration);
  };

  const disposables: vscode.Disposable[] = [
    diagnostics,
    lensesChanged,
    {
      dispose: () => {
        wsCheckGen++;
        timers.forEach((t) => clearTimeout(t));
        timers.clear();
        clearTimeout(wsCheckTimer);
        clearTimeout(lensTimer);
        docCheckGen.clear();
        cachedProblems.clear();
        diagExcludes.clear();
      },
    },
    workspace.onDidChange(() => {
      scheduleWorkspaceCheck();
      scheduleLensRefresh();
    }),
    workspace.onDidChangeDeclarations((changedUri) => {
      for (const doc of vscode.workspace.textDocuments) {
        if (!doc.isClosed && isJsTsDocument(doc) && doc.uri.toString() !== changedUri) {
          scheduleCheck(doc);
        }
      }
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const uri of e.files) {
        const prefix = uri.toString();
        const matches = (k: string): boolean => k === prefix || k.startsWith(`${prefix}/`);
        for (const key of [...cachedProblems.keys()]) {
          if (matches(key)) {
            clearTimeout(timers.get(key));
            timers.delete(key);
            cachedProblems.delete(key);
            diagnostics.delete(vscode.Uri.parse(key));
          }
        }
      }
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const { oldUri } of e.files) {
        const prefix = oldUri.toString();
        const matches = (k: string): boolean => k === prefix || k.startsWith(`${prefix}/`);
        for (const key of [...cachedProblems.keys()]) {
          if (matches(key)) {
            clearTimeout(timers.get(key));
            timers.delete(key);
            cachedProblems.delete(key);
            diagnostics.delete(vscode.Uri.parse(key));
          }
        }
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('openjs.codeLens')) lensesChanged.fire();
      if (e.affectsConfiguration('openjs.diagnostics') || e.affectsConfiguration('openjs.js.target')) {
        vscode.workspace.textDocuments.forEach(checkDocument);
        scheduleWorkspaceCheck();
      }
    }),
    vscode.workspace.onDidOpenTextDocument(checkDocument),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!isJsTsDocument(e.document)) return;
      const key = e.document.uri.toString();
      if (!workspace.isIndexable(e.document.uri)) {
        diagnostics.delete(e.document.uri);
        cachedProblems.delete(key);
        return;
      }
      if (e.contentChanges.length === 0) return;
      docCheckGen.set(key, ++docCheckSeq);
      scheduleCheck(e.document);
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => checkDocument(doc)),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      clearTimeout(timers.get(key));
      timers.delete(key);
      if (vscode.workspace.getConfiguration('openjs.diagnostics').get<string>('scope', 'open') !== 'workspace') {
        docCheckGen.delete(key);
        diagnostics.delete(doc.uri);
        cachedProblems.delete(key);
      }
    }),

    // Hover (Visual Studio Quick Info + framework keys)
    vscode.languages.registerHoverProvider(SELECTOR, {
      provideHover(document, position) {
        const doc = workspace.doc(document);
        const offset = document.offsetAt(position);
        const fKey = frameworkKeyAt(doc.info.keys, offset);
        if (fKey) {
          const uses = index.keys(fKey.kind, fKey.name);
          const title = fKey.kind === 'route' ? vscode.l10n.t('Route') : vscode.l10n.t('Environment Variable');
          const md = new vscode.MarkdownString();
          md.appendCodeblock(`${fKey.detail ? `${fKey.detail} ` : ''}${fKey.name}`, 'text');
          md.appendMarkdown(`**${title}**: ${vscode.l10n.t('{0} reference(s) in workspace', uses.length)}`);
          if (fKey.kind === 'env') {
            const envFiles = [...new Set(workspace.envKeyLocations(fKey.name).map((l) => workspace.relPathFor(vscode.Uri.parse(l.uri))))];
            if (envFiles.length > 0) {
              md.appendMarkdown(`\n\n${vscode.l10n.t('Defined in:')} ${envFiles.map((f) => `\`${f}\``).join(', ')}`);
            }
          }
          return new vscode.Hover(md, rangeOf(doc, fKey));
        }
        const info = service.hover(doc, offset);
        if (!info) return undefined;
        return new vscode.Hover(
          formatQuickInfo(info.signature, info.summary, info.notes, info.deprecated, info.docsUrl),
          rangeOf(doc, info.range),
        );
      },
    }),

    // Completion (members, locals, imports, globals, auto-import, keywords, process.env keys)
    vscode.languages.registerCompletionItemProvider(SELECTOR, {
      provideCompletionItems(document, position) {
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        if (/\bprocess\.env\.[A-Za-z0-9_$]*$/.test(linePrefix)) {
          const seen = new Set<string>();
          const envItems: vscode.CompletionItem[] = [];
          for (const { name, source } of workspace.envKeyNames()) {
            if (seen.has(name)) continue;
            seen.add(name);
            const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Variable);
            item.detail = source;
            envItems.push(item);
          }
          for (const file of index.files.values()) {
            for (const k of file.keys) {
              if (k.kind === 'env' && !seen.has(k.name)) {
                seen.add(k.name);
                const item = new vscode.CompletionItem(k.name, vscode.CompletionItemKind.Variable);
                item.detail = 'process.env';
                envItems.push(item);
              }
            }
          }
          if (envItems.length > 0) return envItems;
        }
        const doc = workspace.doc(document);
        const items = service.complete(doc, document.offsetAt(position));
        return items.map((c) => {
          const item = new vscode.CompletionItem(c.label, KINDS[c.kind][1]);
          item.detail = c.detail;
          if (c.deprecated) item.tags = [vscode.CompletionItemTag.Deprecated];
          if (c.sym && (c.sym.summary || c.sym.notes || c.sym.deprecated)) {
            const body = formatDocBody(c.sym.summary, c.sym.notes, c.sym.deprecated);
            if (body) item.documentation = new vscode.MarkdownString(body);
          }
          if (c.autoImport) {
            const stmt = c.autoImport.isDefault
              ? `import ${c.autoImport.name} from '${c.autoImport.specifier}';\n`
              : `import { ${c.autoImport.name} } from '${c.autoImport.specifier}';\n`;
            item.additionalTextEdits = [vscode.TextEdit.insert(new vscode.Position(0, 0), stmt)];
          }
          return item;
        });
      },
    }, '.', "'", '"', '/'),

    // `/**` above a declaration offers its JSDoc snippet: summary, @param, and @returns.
    vscode.languages.registerCompletionItemProvider(SELECTOR, {
      provideCompletionItems(document, position) {
        const line = document.lineAt(position.line).text;
        const before = /\/\*\*$/.exec(line.slice(0, position.character));
        const after = /^\s*(\*\/)?\s*$/.exec(line.slice(position.character));
        if (!before || !after) return undefined;
        const lineEnd = document.offsetAt(new vscode.Position(position.line, line.length));
        const src = document.getText();
        const closedSrc = after[1] ? src : `${src.slice(0, lineEnd)} */${src.slice(lineEnd)}`;
        const doc = openDoc(document.uri.toString(), closedSrc, workspace.relPathFor(document.uri), '');
        const searchFrom = after[1] ? lineEnd : lineEnd + 3;
        const allSyms: Sym[] = [];
        for (const s of doc.info.symbols) {
          allSyms.push(s);
          for (const m of s.members ?? []) allSyms.push(m);
        }
        const target = allSyms
          .filter((s) => s.start >= searchFrom && /^\s*$/.test(closedSrc.slice(searchFrom, s.start)))
          .sort((a, b) => a.start - b.start)[0];
        if (!target) return undefined;

        const escape = (text: string): string => text.replace(/[$}\\]/g, '\\$&');
        let stop = 1;
        const tags: string[] = [];
        for (const p of target.params ?? []) {
          tags.push(`@param ${escape(p.name)} \${${++stop}}`);
        }
        if ((target.kind === 'function' || target.kind === 'method') && target.type !== 'void') {
          tags.push(`@returns \${${++stop}}`);
        }
        const body = ['/**', ' * ${1}', ...(tags.length ? tags.map((t) => ` * ${t}`) : []), ' */'].join('\n');
        const descMap: Partial<Record<SymKind, string>> = {
          function: vscode.l10n.t('JSDoc comment for this function'),
          method: vscode.l10n.t('JSDoc comment for this method'),
          class: vscode.l10n.t('JSDoc comment for this class'),
          interface: vscode.l10n.t('JSDoc comment for this interface'),
          property: vscode.l10n.t('JSDoc comment for this property'),
        };
        const item = new vscode.CompletionItem(
          { label: '/** */', description: descMap[target.kind] ?? vscode.l10n.t('JSDoc comment') },
          vscode.CompletionItemKind.Snippet,
        );
        item.insertText = new vscode.SnippetString(body);
        item.range = new vscode.Range(position.line, position.character - 3, position.line, line.length);
        item.filterText = '/**';
        item.sortText = '\0';
        item.preselect = true;
        return [item];
      },
    }, '*'),

    // Signature Help
    vscode.languages.registerSignatureHelpProvider(SELECTOR, {
      provideSignatureHelp(document, position) {
        const doc = workspace.doc(document);
        const info = service.signatureHelp(doc, document.offsetAt(position));
        if (!info) return undefined;
        const sig = new vscode.SignatureInformation(info.label, info.summary);
        sig.parameters = info.params.map((p) => new vscode.ParameterInformation(p.label, p.doc));
        const help = new vscode.SignatureHelp();
        help.signatures = [sig];
        help.activeSignature = 0;
        help.activeParameter = info.activeParam;
        return help;
      },
    }, '(', ','),

    // Go to Definition (symbols, locals, and framework keys)
    vscode.languages.registerDefinitionProvider(SELECTOR, {
      async provideDefinition(document, position) {
        const doc = workspace.doc(document);
        const offset = document.offsetAt(position);
        const fKey = frameworkKeyAt(doc.info.keys, offset);
        if (fKey) {
          const locs: vscode.Location[] = [];
          if (fKey.kind === 'env') {
            for (const envLoc of workspace.envKeyLocations(fKey.name)) {
              const t = await workspace.textAt(envLoc.uri);
              if (t) locs.push(new vscode.Location(vscode.Uri.parse(envLoc.uri), rangeOf(t, envLoc)));
            }
          }
          const decls = index.keys(fKey.kind, fKey.name).filter((u) => u.use.declares || fKey.kind === 'env');
          for (const d of decls) {
            const t = await workspace.textAt(d.uri);
            if (t) locs.push(new vscode.Location(vscode.Uri.parse(d.uri), rangeOf(t, d.use)));
          }
          if (locs.length > 0) return locs;
        }
        const resolved = service.resolve(doc, offset);
        if (!resolved) return undefined;
        if (resolved.local) {
          return new vscode.Location(document.uri, rangeOf(doc, resolved.local));
        }
        const locs = (await Promise.all(resolved.syms.map(locationOf))).filter((l): l is vscode.Location => Boolean(l));
        return locs.length ? locs : undefined;
      },
    }),

    // Go to Declaration (overridden base method / interface declaration)
    vscode.languages.registerDeclarationProvider(SELECTOR, {
      async provideDeclaration(document, position) {
        const doc = workspace.doc(document);
        const sym = service.resolve(doc, document.offsetAt(position))?.syms[0];
        if (!sym) return undefined;
        const base = service.overrideTarget(sym);
        return locationOf(base ?? sym);
      },
    }),

    // Go to Type Definition
    vscode.languages.registerTypeDefinitionProvider(SELECTOR, {
      async provideTypeDefinition(document, position) {
        const doc = workspace.doc(document);
        const sym = service.typeOfAt(doc, document.offsetAt(position));
        return sym ? locationOf(sym) : undefined;
      },
    }),

    // Go to Implementation
    vscode.languages.registerImplementationProvider(SELECTOR, {
      async provideImplementation(document, position) {
        const doc = workspace.doc(document);
        const resolved = service.resolve(doc, document.offsetAt(position));
        const sym = resolved?.syms[0];
        if (!sym) return undefined;
        const subs = index.subtypesOf(sym);
        const locs = (await Promise.all(subs.map(locationOf))).filter((l): l is vscode.Location => Boolean(l));
        return locs.length ? locs : undefined;
      },
    }),

    // Find All References
    vscode.languages.registerReferenceProvider(SELECTOR, {
      provideReferences: (document, position, context) => allReferences(document, position, context.includeDeclaration),
    }),

    // Document Highlight (Read vs Write classification)
    vscode.languages.registerDocumentHighlightProvider(SELECTOR, {
      provideDocumentHighlights(document, position) {
        const doc = workspace.doc(document);
        return service.highlights(doc, document.offsetAt(position)).map((h) =>
          new vscode.DocumentHighlight(
            rangeOf(doc, h),
            h.write ? vscode.DocumentHighlightKind.Write : vscode.DocumentHighlightKind.Read,
          ),
        );
      },
    }),

    // Type Hierarchy
    vscode.languages.registerTypeHierarchyProvider(SELECTOR, {
      async prepareTypeHierarchy(document, position) {
        const doc = workspace.doc(document);
        const sym = service.resolve(doc, document.offsetAt(position))?.syms.find(
          (s) => s.kind === 'class' || s.kind === 'interface',
        );
        return sym ? hierarchyItem(sym) : undefined;
      },
      async provideTypeHierarchySupertypes(item) {
        const sym = index.findType(item.detail ?? item.name);
        if (!sym) return [];
        const parents = service.supertypesOf(sym);
        return (await Promise.all(parents.map(hierarchyItem))).filter((i): i is vscode.TypeHierarchyItem => Boolean(i));
      },
      async provideTypeHierarchySubtypes(item) {
        const sym = index.findType(item.detail ?? item.name);
        if (!sym) return [];
        const subs = index.subtypesOf(sym);
        return (await Promise.all(subs.map(hierarchyItem))).filter((i): i is vscode.TypeHierarchyItem => Boolean(i));
      },
    }),

    // Call Hierarchy
    vscode.languages.registerCallHierarchyProvider(SELECTOR, {
      prepareCallHierarchy(document, position) {
        const doc = workspace.doc(document);
        const sym = service.resolve(doc, document.offsetAt(position))?.syms.find(
          (s) => s.kind === 'function' || s.kind === 'method' || s.kind === 'class',
        );
        return sym ? callItem(doc, sym) : undefined;
      },
      async provideCallHierarchyOutgoingCalls(item) {
        const sym = callables.get(item);
        if (!sym) return [];
        const doc = await workspace.docAt(sym.uri);
        if (!doc) return [];
        const byCallee = new Map<string, { sym: Sym; ranges: vscode.Range[] }>();
        for (const c of service.outgoingCalls(doc, sym)) {
          const entry = byCallee.get(c.callee.fqn) ?? { sym: c.callee, ranges: [] };
          entry.ranges.push(rangeOf(doc, c.span));
          byCallee.set(c.callee.fqn, entry);
        }
        const out: vscode.CallHierarchyOutgoingCall[] = [];
        const entries = [...byCallee.values()];
        const calleeDocs = await Promise.all(entries.map(({ sym: callee }) => workspace.docAt(callee.uri)));
        for (let i = 0; i < entries.length; i++) {
          const calleeDoc = calleeDocs[i];
          if (calleeDoc) out.push(new vscode.CallHierarchyOutgoingCall(callItem(calleeDoc, entries[i].sym), entries[i].ranges));
        }
        return out;
      },
      async provideCallHierarchyIncomingCalls(item) {
        const sym = callables.get(item);
        if (!sym) return [];
        const out: vscode.CallHierarchyIncomingCall[] = [];
        const candidateUris = workspace.candidateUris(sym.name);
        for (let i = 0; i < candidateUris.length; i += 32) {
          const docs = await Promise.all(candidateUris.slice(i, i + 32).map((uri) => workspace.docAt(uri)));
          for (const doc of docs) {
            if (!doc) continue;
            const byCaller = new Map<string, { caller?: Sym; ranges: vscode.Range[] }>();
            for (const c of service.incomingCalls(doc, sym)) {
              const key = c.caller?.fqn ?? '<module>';
              const entry = byCaller.get(key) ?? { caller: c.caller, ranges: [] };
              entry.ranges.push(rangeOf(doc, c.span));
              byCaller.set(key, entry);
            }
            for (const { caller, ranges } of byCaller.values()) {
              out.push(new vscode.CallHierarchyIncomingCall(callItem(doc, caller), ranges));
            }
          }
        }
        return out;
      },
    }),

    // Rename
    vscode.languages.registerRenameProvider(SELECTOR, {
      prepareRename(document, position) {
        const doc = workspace.doc(document);
        const resolved = service.resolve(doc, document.offsetAt(position));
        if (!resolved) return undefined;
        if (resolved.syms[0] && workspace.isStub(resolved.syms[0].uri)) return undefined;
        return rangeOf(doc, resolved.range);
      },
      async provideRenameEdits(document, position, newName) {
        if (!/^#?[A-Za-z_$][\w$]*$/.test(newName)) return undefined;
        const doc = workspace.doc(document);
        const resolved = service.resolve(doc, document.offsetAt(position));
        const isClass = resolved?.syms[0]?.kind === 'class';
        const locs = await allReferences(document, position, true);
        const edit = new vscode.WorkspaceEdit();
        for (const loc of locs) {
          // Do not replace kebab-case Stimulus controller identifiers in HTML templates with a PascalCase class name.
          if (isClass && !/\.[cm]?[jt]sx?$/i.test(loc.uri.path)) continue;
          edit.replace(loc.uri, loc.range, newName);
        }
        return edit;
      },
    }),

    // Linked Editing Ranges for JSX/TSX opening and closing tags (`<Tag>...</Tag>`)
    vscode.languages.registerLinkedEditingRangeProvider(
      [{ language: 'javascriptreact' }, { language: 'typescriptreact' }],
      {
        provideLinkedEditingRanges(document, position) {
          const doc = workspace.doc(document);
          const offset = document.offsetAt(position);
          const path = pathAt(doc.program, offset);
          const el = [...path].reverse().find((n): n is JsxElement => n.kind === 'JsxElement' && !n.selfClosing);
          if (!el) return undefined;
          const tagName = doc.src.slice(el.tag.start, el.tag.end);
          if (!tagName || !/^[A-Za-z_$][\w$.:-]*$/.test(tagName)) return undefined;
          const closeSuffix = `</${tagName}>`;
          if (!doc.src.startsWith(closeSuffix, el.end - closeSuffix.length)) return undefined;
          const closeStart = el.end - tagName.length - 1;
          const closeEnd = el.end - 1;
          const onOpen = offset >= el.tag.start && offset <= el.tag.end;
          const onClose = offset >= closeStart && offset <= closeEnd;
          if (!onOpen && !onClose) return undefined;
          return new vscode.LinkedEditingRanges([
            rangeOf(doc, { start: el.tag.start, end: el.tag.end }),
            rangeOf(doc, { start: closeStart, end: closeEnd }),
          ]);
        },
      },
    ),

    // Document Symbols (Outline)
    vscode.languages.registerDocumentSymbolProvider(SELECTOR, {
      provideDocumentSymbols(document) {
        const doc = workspace.doc(document);
        const toSymbol = (sym: Sym): vscode.DocumentSymbol => {
          const ds = new vscode.DocumentSymbol(
            sym.name,
            sym.type ?? '',
            KINDS[sym.kind][0],
            rangeOf(doc, { start: sym.start, end: sym.end }),
            rangeOf(doc, { start: sym.nameStart, end: sym.nameEnd }),
          );
          if (sym.members) ds.children = sym.members.map(toSymbol);
          return ds;
        };
        return doc.info.symbols.map(toSymbol);
      },
    }),

    // Workspace Symbols
    vscode.languages.registerWorkspaceSymbolProvider({
      async provideWorkspaceSymbols(query) {
        workspace.flush();
        const syms = service.workspaceSymbols(query);
        const locs = await Promise.all(syms.map(locationOf));
        const out: vscode.SymbolInformation[] = [];
        for (let i = 0; i < syms.length; i++) {
          const loc = locs[i];
          if (loc) out.push(new vscode.SymbolInformation(syms[i].name, KINDS[syms[i].kind][0], syms[i].container ?? '', loc));
        }
        return out;
      },
    }),

    // Semantic Tokens (full document + range)
    vscode.languages.registerDocumentSemanticTokensProvider(SELECTOR, {
      provideDocumentSemanticTokens(document) {
        const doc = workspace.doc(document);
        return encodeSemanticTokens(doc, service.semanticTokens(doc));
      },
    }, LEGEND),

    vscode.languages.registerDocumentRangeSemanticTokensProvider(SELECTOR, {
      provideDocumentRangeSemanticTokens(document, range) {
        const doc = workspace.doc(document);
        const span = { start: document.offsetAt(range.start), end: document.offsetAt(range.end) };
        return encodeSemanticTokens(doc, service.semanticTokens(doc, span));
      },
    }, LEGEND),

    // Inlay Hints
    vscode.languages.registerInlayHintsProvider(SELECTOR, {
      provideInlayHints(document, range) {
        const doc = workspace.doc(document);
        const cfg = vscode.workspace.getConfiguration('openjs.inlayHints', document.uri);
        const startOff = document.offsetAt(range.start);
        const endOff = document.offsetAt(range.end);
        const hints = service.inlayHints(doc, {
          parameterNames: cfg.get<'none' | 'literals' | 'all'>('parameterNames', 'literals'),
          variableTypes: cfg.get<boolean>('variableTypes', false),
          returnTypes: cfg.get<boolean>('returnTypes', false),
        }, { start: startOff, end: endOff });
        return hints
          .filter((h) => h.offset >= startOff && h.offset <= endOff)
          .map((h) => {
            const hint = new vscode.InlayHint(
              document.positionAt(h.offset),
              h.label,
              h.kind === 'parameter' ? vscode.InlayHintKind.Parameter : vscode.InlayHintKind.Type,
            );
            hint.paddingLeft = h.paddingLeft;
            hint.paddingRight = h.paddingRight;
            if (h.edit) {
              hint.textEdits = [vscode.TextEdit.replace(rangeOf(doc, h.edit), h.edit.text)];
            }
            return hint;
          });
      },
    }),

    // CodeLens (references, implementations, overrides)
    vscode.languages.registerCodeLensProvider(SELECTOR, {
      onDidChangeCodeLenses: lensesChanged.event,
      provideCodeLenses(document) {
        if (!workspace.isIndexable(document.uri)) return [];
        const cfg = vscode.workspace.getConfiguration('openjs.codeLens', document.uri);
        const showRefs = cfg.get<boolean>('references', true);
        const showImpl = cfg.get<boolean>('implementations', true);
        const showOver = cfg.get<boolean>('overrides', true);
        if (!showRefs && !showImpl && !showOver) return [];
        const doc = workspace.doc(document);
        const lenses: vscode.CodeLens[] = [];
        const MAX_LENSES = 500;
        for (const sym of doc.info.symbols) {
          if (lenses.length >= MAX_LENSES) break;
          const r = rangeOf(doc, { start: sym.nameStart, end: sym.nameEnd });
          if (showRefs) lenses.push(new CountLens(r, document, 'references', sym));
          if (showImpl && (sym.kind === 'class' || sym.kind === 'interface')) {
            lenses.push(new CountLens(r, document, 'implementations', sym));
          }
          if (sym.kind === 'class' || sym.kind === 'interface') {
            for (const m of sym.members ?? []) {
              if (lenses.length >= MAX_LENSES) break;
              if (m.nameEnd <= m.nameStart) continue;
              const mr = rangeOf(doc, { start: m.nameStart, end: m.nameEnd });
              if (showRefs && (m.kind === 'method' || m.kind === 'property')) {
                lenses.push(new CountLens(mr, document, 'references', m));
              }
              if (m.kind === 'method' && showOver) {
                const base = service.overrideTarget(m);
                if (base) {
                  lenses.push(new CountLens(mr, document, 'overrides', m));
                }
              }
            }
          }
        }
        return lenses;
      },
      async resolveCodeLens(lens, token) {
        if (!(lens instanceof CountLens) || token.isCancellationRequested || lens.document.isClosed) return lens;
        const uriStr = lens.document.uri.toString();
        const { line, character } = lens.range.start;
        if (lens.kind === 'references') {
          const locs = await referencesForSym(lens.sym, false);
          if (token.isCancellationRequested || lens.document.isClosed) return lens;
          const count = locs.length;
          lens.command = count > 0
            ? {
                title: count === 1 ? vscode.l10n.t('1 reference') : vscode.l10n.t('{0} references', count),
                command: 'openjs.showReferences',
                arguments: [uriStr, line, character, lens.sym.fqn],
              }
            : {
                title: vscode.l10n.t('{0} references', 0),
                command: '',
              };
        } else if (lens.kind === 'implementations') {
          const subs = index.subtypesOf(lens.sym);
          const locs = (await Promise.all(subs.map(locationOf))).filter((l): l is vscode.Location => Boolean(l));
          if (token.isCancellationRequested || lens.document.isClosed) return lens;
          lens.command = locs.length > 0
            ? {
                title: locs.length === 1 ? vscode.l10n.t('1 implementation') : vscode.l10n.t('{0} implementations', locs.length),
                command: 'openjs.showImplementations',
                arguments: [uriStr, line, character, lens.sym.fqn],
              }
            : {
                title: vscode.l10n.t('{0} implementations', 0),
                command: '',
              };
        } else if (lens.kind === 'overrides') {
          const base = service.overrideTarget(lens.sym);
          if (base) {
            const loc = await locationOf(base);
            if (token.isCancellationRequested || lens.document.isClosed) return lens;
            const isInterface = base.container ? index.findType(base.container)?.kind === 'interface' : false;
            lens.command = loc
              ? {
                  title: isInterface ? vscode.l10n.t('implements {0}', base.fqn) : vscode.l10n.t('overrides {0}', base.fqn),
                  command: 'openjs.goToOverride',
                  arguments: [uriStr, line, character, base.uri, base.nameStart, base.nameEnd],
                }
              : {
                  title: isInterface ? vscode.l10n.t('implements {0}', base.fqn) : vscode.l10n.t('overrides {0}', base.fqn),
                  command: '',
                };
          } else {
            lens.command = { title: '', command: '' };
          }
        }
        return lens;
      },
    }),

    // Permanent primitive-argument CodeLens commands (avoids VS Code's disposable
    // `_vscode_delegate_cmd_*` proxy invalidation when CodeLenses refresh).
    vscode.commands.registerCommand('openjs.showReferences', async (uriStr: string, line: number, character: number, symFqn?: string) => {
      const uri = vscode.Uri.parse(uriStr);
      const pos = new vscode.Position(line, character);
      const sym = symFqn ? index.findFqn(symFqn).find((s) => s.uri === uriStr) : undefined;
      let locs: vscode.Location[];
      if (sym) {
        locs = await referencesForSym(sym, false);
      } else {
        const doc = await vscode.workspace.openTextDocument(uri);
        locs = await allReferences(doc, pos, false);
      }
      await vscode.commands.executeCommand('editor.action.showReferences', uri, pos, locs);
    }),

    vscode.commands.registerCommand('openjs.showImplementations', async (uriStr: string, line: number, character: number, symFqn?: string) => {
      const uri = vscode.Uri.parse(uriStr);
      const pos = new vscode.Position(line, character);
      const sym = symFqn ? index.findFqn(symFqn).find((s) => s.uri === uriStr) : undefined;
      const subs = sym ? index.subtypesOf(sym) : [];
      const locs = (await Promise.all(subs.map(locationOf))).filter((l): l is vscode.Location => Boolean(l));
      await vscode.commands.executeCommand('editor.action.showReferences', uri, pos, locs);
    }),

    vscode.commands.registerCommand('openjs.goToOverride', async (uriStr: string, line: number, character: number, targetUriStr: string, start: number, end: number) => {
      const text = await workspace.textAt(targetUriStr);
      if (!text) return;
      const loc = new vscode.Location(vscode.Uri.parse(targetUriStr), rangeOf(text, { start, end }));
      await vscode.commands.executeCommand('editor.action.goToLocations', vscode.Uri.parse(uriStr), new vscode.Position(line, character), [loc], 'goto');
    }),

    // Folding Ranges
    vscode.languages.registerFoldingRangeProvider(SELECTOR, {
      provideFoldingRanges(document) {
        const doc = workspace.doc(document);
        return folds(doc).map((f) => {
          const r = rangeOf(doc, f);
          return new vscode.FoldingRange(r.start.line, r.end.line, f.kind ? FOLDS[f.kind] : undefined);
        });
      },
    }),

    // Smart Selection Ranges
    vscode.languages.registerSelectionRangeProvider(SELECTOR, {
      provideSelectionRanges(document, positions) {
        const doc = workspace.doc(document);
        return positions.map((pos) => {
          const spans = selections(doc, document.offsetAt(pos));
          let cur: vscode.SelectionRange | undefined;
          for (let i = spans.length - 1; i >= 0; i--) {
            cur = new vscode.SelectionRange(rangeOf(doc, spans[i]), cur);
          }
          return cur ?? new vscode.SelectionRange(new vscode.Range(pos, pos));
        });
      },
    }),

    // Document Links (import specifiers)
    vscode.languages.registerDocumentLinkProvider(SELECTOR, {
      provideDocumentLinks(document) {
        const doc = workspace.doc(document);
        const links: vscode.DocumentLink[] = [];
        for (const info of importLinks(doc)) {
          const target = index.resolveModule(doc.info, info.specifier)[0];
          if (target) {
            links.push(new vscode.DocumentLink(rangeOf(doc, info), vscode.Uri.parse(target.uri)));
          }
        }
        return links;
      },
    }),

    // Code Actions (quick fixes, refactorings, Organize Imports, Fix All)
    vscode.languages.registerCodeActionsProvider(SELECTOR, {
      provideCodeActions(document, range, context) {
        const doc = workspace.doc(document);
        const problems = cachedProblems.get(document.uri.toString()) ?? runChecks(doc, service);
        const span = { start: document.offsetAt(range.start), end: document.offsetAt(range.end) };
        const only = context.only;
        const wantsQuickOrRefactor = !only ||
          only.contains(vscode.CodeActionKind.QuickFix) ||
          only.contains(vscode.CodeActionKind.Refactor) ||
          vscode.CodeActionKind.QuickFix.contains(only) ||
          vscode.CodeActionKind.Refactor.contains(only);
        const wantsOrganize = !only ||
          only.contains(vscode.CodeActionKind.SourceOrganizeImports) ||
          vscode.CodeActionKind.SourceOrganizeImports.contains(only);
        const fixAllKind = vscode.CodeActionKind.SourceFixAll.append('openjs');
        const wantsFixAll = !only ||
          only.contains(fixAllKind) ||
          fixAllKind.contains(only);
        const result: vscode.CodeAction[] = [];

        if (wantsQuickOrRefactor) {
          for (const a of codeActions(doc, span, problems, service)) {
            const kind = a.kind === 'quickfix' ? vscode.CodeActionKind.QuickFix : vscode.CodeActionKind.Refactor;
            const act = new vscode.CodeAction(a.title, kind);
            act.isPreferred = a.isPreferred;
            act.edit = new vscode.WorkspaceEdit();
            for (const e of a.edits) act.edit.replace(document.uri, rangeOf(doc, e), e.text);
            result.push(act);
          }
        }

        if (wantsOrganize) {
          const unused = new Set(problems.filter((p) => p.code === 'unused-import').map((p) => doc.src.slice(p.start, p.end)));
          const orgEdits = organizeImports(doc, unused);
          if (orgEdits.length > 0) {
            const org = new vscode.CodeAction(vscode.l10n.t('Organize Imports'), vscode.CodeActionKind.SourceOrganizeImports);
            org.edit = new vscode.WorkspaceEdit();
            for (const e of orgEdits) org.edit.replace(document.uri, rangeOf(doc, e), e.text);
            result.push(org);
          }
        }

        if (wantsFixAll) {
          const allEdits = fixAll(doc, problems);
          if (allEdits.length > 0) {
            const fix = new vscode.CodeAction(vscode.l10n.t('Fix all auto-fixable problems'), fixAllKind);
            fix.edit = new vscode.WorkspaceEdit();
            for (const e of allEdits) fix.edit.replace(document.uri, rangeOf(doc, e), e.text);
            result.push(fix);
          }
        }

        return result;
      },
    }),

    // Document Formatting (Prettier / Biome / built-in token-verified formatter)
    vscode.languages.registerDocumentFormattingEditProvider(SELECTOR, {
      async provideDocumentFormattingEdits(document, options) {
        const external = await tools.format(document);
        if (external !== undefined) return external;
        const formatted = builtinFormat(document.getText(), { tabSize: options.tabSize, insertSpaces: options.insertSpaces });
        if (!formatted) return [];
        const full = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        return [vscode.TextEdit.replace(full, formatted)];
      },
    }),

    // Range Formatting
    vscode.languages.registerDocumentRangeFormattingEditProvider(SELECTOR, {
      async provideDocumentRangeFormattingEdits(document, range, options) {
        const external = await tools.format(document);
        if (external !== undefined) return external.filter((e) => e.range.intersection(range));
        const slice = document.getText(range);
        const formatted = builtinFormat(slice, { tabSize: options.tabSize, insertSpaces: options.insertSpaces });
        if (!formatted) return [];
        const trimmed = formatted.replace(/\r?\n$/, '');
        return trimmed === slice ? [] : [vscode.TextEdit.replace(range, trimmed)];
      },
    }),

    // On-Type Formatting (trim trailing whitespace on newline)
    vscode.languages.registerOnTypeFormattingEditProvider(SELECTOR, {
      provideOnTypeFormattingEdits(document, position) {
        const line = document.lineAt(Math.max(0, position.line - 1));
        const trimmed = line.text.replace(/[ \t]+$/, '');
        return trimmed === line.text ? [] : [vscode.TextEdit.replace(line.range, trimmed)];
      },
    }, '\n'),

    // Organize Imports command
    vscode.commands.registerCommand('openjs.organizeImports', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isJsTsDocument(editor.document)) return;
      const doc = workspace.doc(editor.document);
      const problems = runChecks(doc, service);
      const unused = new Set(problems.filter((p) => p.code === 'unused-import').map((p) => doc.src.slice(p.start, p.end)));
      const edits = organizeImports(doc, unused);
      if (edits.length === 0) return;
      const wsEdit = new vscode.WorkspaceEdit();
      for (const e of edits) wsEdit.replace(editor.document.uri, rangeOf(doc, e), e.text);
      await vscode.workspace.applyEdit(wsEdit);
    }),

    // Format JS/TS Files command
    vscode.commands.registerCommand('openjs.formatFiles', async (uri?: vscode.Uri) => {
      const root = uri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
      if (!root) return;
      const editorCfg = vscode.workspace.getConfiguration('editor', root);
      const tabSize = editorCfg.get<number>('tabSize', 2);
      const insertSpaces = editorCfg.get<boolean>('insertSpaces', true);
      const engine = vscode.workspace.getConfiguration('openjs.format', root).get<string>('engine', 'openjs');
      const useExternal = engine === 'prettier' || engine === 'biome';
      const files = (await vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}'), '**/node_modules/**'))
        .filter((f) => !workspace.isExcluded(f));
      const wsEdit = new vscode.WorkspaceEdit();
      let changed = 0;
      for (const file of files) {
        if (useExternal) {
          const doc = await vscode.workspace.openTextDocument(file);
          const external = await tools.format(doc);
          if (external !== undefined) {
            if (external.length > 0) {
              for (const edit of external) wsEdit.replace(file, edit.range, edit.newText);
              changed++;
            }
            continue;
          }
          const formatted = builtinFormat(doc.getText(), { tabSize, insertSpaces });
          if (formatted) {
            wsEdit.replace(file, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), formatted);
            changed++;
          }
          continue;
        }
        const text = await workspace.textAt(file.toString());
        if (!text || text.src.length > 1_000_000) continue;
        const formatted = builtinFormat(text.src, { tabSize, insertSpaces });
        if (formatted) {
          wsEdit.replace(file, rangeOf(text, { start: 0, end: text.src.length }), formatted);
          changed++;
        }
      }
      if (changed > 0) {
        await vscode.workspace.applyEdit(wsEdit);
        void vscode.window.showInformationMessage(vscode.l10n.t('Formatted {0} file(s).', changed));
      }
    }),

    // Show Dependencies / Show Dependants
    vscode.commands.registerCommand('openjs.showDependencies', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const doc = workspace.doc(editor.document);
      const locs: vscode.Location[] = [];
      const seen = new Set<string>();
      const addSpec = (specifier: string): void => {
        const target = index.resolveModule(doc.info, specifier)[0];
        if (target && !seen.has(target.uri)) {
          seen.add(target.uri);
          locs.push(new vscode.Location(vscode.Uri.parse(target.uri), new vscode.Position(0, 0)));
        }
      };
      for (const imp of doc.info.imports) addSpec(imp.specifier);
      for (const exp of doc.info.exports) if (exp.specifier) addSpec(exp.specifier);
      if (doc.info.moduleRefs) for (const ref of doc.info.moduleRefs) addSpec(ref.specifier);
      if (locs.length === 0) {
        void vscode.window.showInformationMessage(vscode.l10n.t('No workspace dependencies found.'));
      } else {
        await vscode.commands.executeCommand('editor.action.peekLocations', editor.document.uri, editor.selection.active, locs, 'peek');
      }
    }),

    vscode.commands.registerCommand('openjs.showDependants', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const doc = workspace.doc(editor.document);
      const locs: vscode.Location[] = [];
      for (const file of index.files.values()) {
        if (file.uri === doc.uri || workspace.isStub(file.uri)) continue;
        const depends = file.imports.some((imp) => index.resolveModule(file, imp.specifier).some((t) => t.uri === doc.uri))
          || file.exports.some((exp) => Boolean(exp.specifier) && index.resolveModule(file, exp.specifier!).some((t) => t.uri === doc.uri))
          || Boolean(file.moduleRefs?.some((ref) => index.resolveModule(file, ref.specifier).some((t) => t.uri === doc.uri)));
        if (depends) {
          locs.push(new vscode.Location(vscode.Uri.parse(file.uri), new vscode.Position(0, 0)));
        }
      }
      if (locs.length === 0) {
        void vscode.window.showInformationMessage(vscode.l10n.t('No workspace dependants found.'));
      } else {
        await vscode.commands.executeCommand('editor.action.peekLocations', editor.document.uri, editor.selection.active, locs, 'peek');
      }
    }),

    // Find Unused & Dead Code across the workspace
    vscode.commands.registerCommand('openjs.findUnused', async () => {
      const host = createWorkspaceHost(workspace);
      await host.ready();

      type UnusedPickItem = vscode.QuickPickItem & { file?: string; line?: number; column?: number };

      const runAudit = async (ignoreTests: boolean, externalSignal?: AbortSignal) => vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: vscode.l10n.t('Scanning workspace for unused and dead code...'),
          cancellable: true,
        },
        async (_progress, token) => {
          const ac = new AbortController();
          const onExternalAbort = (): void => ac.abort();
          if (externalSignal?.aborted) ac.abort();
          externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
          const sub = token.onCancellationRequested(() => ac.abort());
          try {
            return await findWorkspaceUnused(host, {
              includeExports: true,
              includeFiles: true,
              includeLocal: true,
              ignoreTests,
              limit: 200,
              signal: ac.signal,
            });
          } finally {
            externalSignal?.removeEventListener('abort', onExternalAbort);
            sub.dispose();
          }
        },
      );

      let ignoreTests = false;
      let result = await runAudit(ignoreTests);
      if (result.cancelled) return;

      const buildItems = (res: typeof result): UnusedPickItem[] => {
        const items: UnusedPickItem[] = [];
        if (res.unusedExports.length > 0) {
          items.push({
            label: vscode.l10n.t('Unused Exports ({0})', res.totals.exports),
            kind: vscode.QuickPickItemKind.Separator,
          });
          for (const exp of res.unusedExports) {
            const note = exp.usedOnlyInTests
              ? vscode.l10n.t('Unused {0} (used only in tests)', exp.kind)
              : exp.usedInternally
                ? vscode.l10n.t('Unused {0} (used internally in file; export can be removed)', exp.kind)
                : vscode.l10n.t('Unused {0} (never referenced)', exp.kind);
            items.push({
              label: `$(export) ${exp.name}`,
              description: `${exp.file}:${exp.line}`,
              detail: note,
              file: exp.file,
              line: exp.line,
              column: exp.column,
            });
          }
        }
        if (res.unreferencedFiles.length > 0) {
          items.push({
            label: vscode.l10n.t('Unreferenced Files ({0})', res.totals.files),
            kind: vscode.QuickPickItemKind.Separator,
          });
          for (const f of res.unreferencedFiles) {
            items.push({
              label: `$(file) ${f.file}`,
              description: vscode.l10n.t('{0} lines, {1} symbols', f.lines, f.symbols),
              detail: f.usedOnlyInTests
                ? vscode.l10n.t('Only imported by test files')
                : vscode.l10n.t('Not imported by any workspace file'),
              file: f.file,
              line: 1,
              column: 1,
            });
          }
        }
        if (res.localIssues.length > 0) {
          items.push({
            label: vscode.l10n.t('Dead & Unused Local Code ({0})', res.totals.local),
            kind: vscode.QuickPickItemKind.Separator,
          });
          for (const issue of res.localIssues) {
            items.push({
              label: `$(warning) ${issue.code}`,
              description: `${issue.file}:${issue.line}`,
              detail: issue.message,
              file: issue.file,
              line: issue.line,
              column: issue.column,
            });
          }
        }
        return items;
      };

      const total = result.totals.exports + result.totals.files + result.totals.local;
      if (total === 0) {
        const checkTests = vscode.l10n.t('Include Test-Only Exports');
        const choice = await vscode.window.showInformationMessage(
          vscode.l10n.t('No unused or dead code found across {0} file(s).', result.filesScanned),
          checkTests,
        );
        if (choice !== checkTests) return;
        ignoreTests = true;
        result = await runAudit(ignoreTests);
        if (result.cancelled) return;
        if (result.totals.exports + result.totals.files + result.totals.local === 0) {
          void vscode.window.showInformationMessage(
            vscode.l10n.t('No unused, dead, or test-only code found across {0} file(s).', result.filesScanned),
          );
          return;
        }
      }

      const qp = vscode.window.createQuickPick<UnusedPickItem>();
      qp.matchOnDescription = true;
      qp.matchOnDetail = true;
      const updatePicker = (res: typeof result): void => {
        const sum = res.totals.exports + res.totals.files + res.totals.local;
        qp.title = ignoreTests
          ? vscode.l10n.t('Unused & Dead Code (ignoring test imports)')
          : vscode.l10n.t('Unused & Dead Code');
        qp.placeholder = sum === 0
          ? vscode.l10n.t('No findings across {0} file(s)', res.filesScanned)
          : vscode.l10n.t('{0} finding(s) across {1} file(s) - select to open', sum, res.filesScanned);
        qp.buttons = [{
          iconPath: new vscode.ThemeIcon('beaker'),
          tooltip: ignoreTests
            ? vscode.l10n.t('Count test imports as usage')
            : vscode.l10n.t('Ignore test imports (surface test-only exports & files)'),
        }];
        qp.items = buildItems(res);
      };
      updatePicker(result);

      let qpDisposed = false;
      let toggleAc: AbortController | undefined;

      qp.onDidTriggerButton(async () => {
        if (qpDisposed) return;
        toggleAc?.abort();
        const ac = new AbortController();
        toggleAc = ac;
        ignoreTests = !ignoreTests;
        qp.busy = true;
        const next = await runAudit(ignoreTests, ac.signal);
        if (qpDisposed || toggleAc !== ac) return;
        qp.busy = false;
        if (!next.cancelled) {
          result = next;
          updatePicker(result);
        }
      });

      qp.onDidAccept(async () => {
        const picked = qp.selectedItems[0];
        qp.hide();
        if (!picked?.file) return;
        const targetUri = host.resolveFileUri(picked.file);
        if (!targetUri) return;
        const pos = new vscode.Position(Math.max(0, (picked.line ?? 1) - 1), Math.max(0, (picked.column ?? 1) - 1));
        const range = new vscode.Range(pos, pos);
        await vscode.window.showTextDocument(vscode.Uri.parse(targetUri), { selection: range });
      });

      qp.onDidHide(() => {
        qpDisposed = true;
        toggleAc?.abort();
        toggleAc = undefined;
        qp.dispose();
      });
      qp.show();
    }),

    // Copy Qualified Name command
    vscode.commands.registerCommand('openjs.copyQualifiedName', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const doc = workspace.doc(editor.document);
      const resolved = service.resolve(doc, editor.document.offsetAt(editor.selection.active));
      const fqn = resolved?.syms[0]?.fqn ?? resolved?.local?.name;
      if (fqn) {
        await vscode.env.clipboard.writeText(fqn);
        void vscode.window.showInformationMessage(vscode.l10n.t('Copied {0}', fqn));
      }
    }),
  ];

  // Bidirectional Stimulus template intelligence (Go to Definition, Hover, Completion)
  // inside HTML, Blade, ERB, Twig, Handlebars, Vue, Svelte, and PHP templates.
  const TEMPLATE_SELECTOR: vscode.DocumentSelector = [
    'html', 'blade', 'erb', 'twig', 'handlebars', 'vue', 'svelte', 'php',
  ].map((language) => ({ language }));

  const findStimulusController = (controllerId: string): Sym | undefined => {
    const target = controllerId.toLowerCase();
    for (const file of index.files.values()) {
      if (file.isDts) continue;
      if (stimulusIdentifier(file.relPath) === target) {
        return file.symbols.find((s) => s.kind === 'class') ?? file.symbols[0];
      }
    }
    return undefined;
  };

  const stimulusTargetAt = (document: vscode.TextDocument, position: vscode.Position): { sym: Sym; range: vscode.Range } | undefined => {
    const text = document.getText();
    if (!text.includes('data-controller') && !text.includes('data-action') && !text.includes('-target')) return undefined;
    const offset = document.offsetAt(position);
    const hit = scanStimulusTemplate(text).find((r) => offset >= r.start && offset <= r.end);
    if (!hit) return undefined;
    const cls = findStimulusController(hit.controller);
    if (!cls) return undefined;
    let sym: Sym | undefined;
    if (hit.kind === 'action' && hit.method) {
      sym = cls.members?.find((m) => m.kind === 'method' && m.name === hit.method);
    } else if (hit.kind === 'target' && hit.target) {
      sym = cls.members?.find((m) => m.kind === 'property' && m.name === `${hit.target}Target`)
        ?? cls.members?.find((m) => m.kind === 'property' && m.name === 'targets')
        ?? cls;
    } else {
      sym = cls;
    }
    if (!sym) return undefined;
    return { sym, range: new vscode.Range(document.positionAt(hit.start), document.positionAt(hit.end)) };
  };

  disposables.push(
    vscode.languages.registerDefinitionProvider(TEMPLATE_SELECTOR, {
      async provideDefinition(document, position) {
        const hit = stimulusTargetAt(document, position);
        if (!hit) return undefined;
        return locationOf(hit.sym);
      },
    }),
    vscode.languages.registerHoverProvider(TEMPLATE_SELECTOR, {
      provideHover(document, position) {
        const hit = stimulusTargetAt(document, position);
        if (!hit) return undefined;
        return new vscode.Hover(
          formatQuickInfo(formatSignature(hit.sym), hit.sym.summary, hit.sym.notes, hit.sym.deprecated),
          hit.range,
        );
      },
    }),
    vscode.languages.registerCompletionItemProvider(TEMPLATE_SELECTOR, {
      provideCompletionItems(document, position) {
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        const actionMatch = /data-action\s*=\s*["'][^"']*(?:->|\s|^)([a-z0-9][a-z0-9_-]*)#([A-Za-z0-9_$]*)$/i.exec(linePrefix);
        if (actionMatch) {
          const cls = findStimulusController(actionMatch[1]);
          if (!cls?.members) return undefined;
          return cls.members
            .filter((m) => m.kind === 'method' && m.name !== 'constructor')
            .map((m) => {
              const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Method);
              item.detail = formatSignature(m);
              if (m.summary) item.documentation = new vscode.MarkdownString(m.summary);
              return item;
            });
        }
        const targetMatch = /data-([a-z0-9][a-z0-9_-]*)-target\s*=\s*["'][^"']*$/i.exec(linePrefix);
        if (targetMatch) {
          const cls = findStimulusController(targetMatch[1]);
          if (!cls?.members) return undefined;
          return cls.members
            .filter((m) => m.kind === 'property' && m.name.endsWith('Target') && !m.name.startsWith('has'))
            .map((m) => {
              const targetName = m.name.slice(0, -'Target'.length);
              const item = new vscode.CompletionItem(targetName, vscode.CompletionItemKind.Property);
              item.detail = formatSignature(m);
              if (m.summary) item.documentation = new vscode.MarkdownString(m.summary);
              return item;
            });
        }
        const ctrlMatch = /data-controller\s*=\s*["'][^"']*$/i.exec(linePrefix);
        if (ctrlMatch) {
          const items: vscode.CompletionItem[] = [];
          const seen = new Set<string>();
          for (const file of index.files.values()) {
            if (file.isDts) continue;
            const id = stimulusIdentifier(file.relPath);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const cls = file.symbols.find((s) => s.kind === 'class');
            const item = new vscode.CompletionItem(id, vscode.CompletionItemKind.Class);
            item.detail = file.relPath;
            if (cls?.summary) item.documentation = new vscode.MarkdownString(cls.summary);
            items.push(item);
          }
          return items;
        }
        return undefined;
      },
    }, '#', '"', "'", ' '),
  );

  // Check already-open JS/TS documents
  vscode.workspace.textDocuments.forEach(checkDocument);
  return disposables;
}
