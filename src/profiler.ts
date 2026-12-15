/**
 * V8 CPU Profiler (`node --cpu-prof`) runner, Profile sidebar view, and inline
 * hot-line editor decorations.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { cdpUrlToPath } from './core/cdp';
import { formatMicros, parseCpuProfile, type CallerEntry, type ParsedProfile, type ProfileEntry } from './core/profile';
import { activeFolder, activeJsTsFile, nodeExecutable } from './launchpad';

export function registerProfiler(): { disposables: vscode.Disposable[]; shown: ReadonlyMap<string, string[]> } {
  let current: ParsedProfile | undefined;
  let currentUri: vscode.Uri | undefined;
  let entriesByPath = new Map<string, ProfileEntry[]>();
  let order: 'self' | 'inclusive' = 'self';
  const shown = new Map<string, string[]>();
  const changed = new vscode.EventEmitter<void>();

  const decoType = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor('editorCodeLens.foreground'),
      margin: '0 0 0 1.5em',
    },
  });

  const paint = (editor: vscode.TextEditor): void => {
    if (!current || editor.document.uri.scheme !== 'file') {
      editor.setDecorations(decoType, []);
      shown.delete(editor.document.uri.toString());
      return;
    }
    const targetPath = editor.document.uri.fsPath.toLowerCase();
    const byLine = new Map<number, number>();
    for (const e of entriesByPath.get(targetPath) ?? []) {
      const val = order === 'self' ? e.selfUs : e.inclusiveUs;
      byLine.set(e.line, (byLine.get(e.line) ?? 0) + val);
    }
    const decos: vscode.DecorationOptions[] = [];
    const records: string[] = [];
    for (const [line, us] of byLine.entries()) {
      const idx = line - 1;
      if (idx < 0 || idx >= editor.document.lineCount) continue;
      const pct = current.totalUs > 0 ? Math.round((us / current.totalUs) * 100) : 0;
      const cost = pct >= 1 ? `${formatMicros(us)} (${pct}%)` : formatMicros(us);
      const end = editor.document.lineAt(idx).range.end;
      decos.push({ range: new vscode.Range(end, end), renderOptions: { after: { contentText: cost } } });
      records.push(`${line}: ${cost}`);
    }
    editor.setDecorations(decoType, decos);
    shown.set(editor.document.uri.toString(), records);
  };

  const refreshAll = (): void => {
    void vscode.commands.executeCommand('setContext', 'openjs.profileOpen', Boolean(current));
    void vscode.commands.executeCommand('setContext', 'openjs.profileOrder', order);
    changed.fire();
    vscode.window.visibleTextEditors.forEach(paint);
  };

  const loadFile = async (uri: vscode.Uri): Promise<void> => {
    const text = await readFile(uri.fsPath, 'utf8');
    const parsed = parseCpuProfile(text);
    if (!parsed) {
      void vscode.window.showErrorMessage(vscode.l10n.t('Could not parse V8 CPU profile.'));
      return;
    }
    current = parsed;
    currentUri = uri;
    entriesByPath = new Map<string, ProfileEntry[]>();
    for (const e of parsed.entries) {
      const p = cdpUrlToPath(e.file).toLowerCase();
      const list = entriesByPath.get(p);
      if (list) list.push(e);
      else entriesByPath.set(p, [e]);
    }
    refreshAll();
  };

  type ProfileNode = ProfileEntry | { kind: 'caller'; caller: CallerEntry };

  const tree: vscode.TreeDataProvider<ProfileNode> = {
    onDidChangeTreeData: changed.event,
    getTreeItem(node) {
      if ('kind' in node) {
        const c = node.caller;
        const item = new vscode.TreeItem(vscode.l10n.t('called by {0}', c.name), vscode.TreeItemCollapsibleState.None);
        item.description = formatMicros(c.us);
        item.iconPath = new vscode.ThemeIcon('call-incoming');
        const fsPath = cdpUrlToPath(c.file);
        item.tooltip = `${fsPath}:${c.line}`;
        item.command = {
          command: 'vscode.open',
          title: vscode.l10n.t('Open'),
          arguments: [vscode.Uri.file(fsPath), { selection: new vscode.Range(c.line - 1, 0, c.line - 1, 0) }],
        };
        return item;
      }
      const entry = node;
      const state = entry.callers.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
      const item = new vscode.TreeItem(entry.name, state);
      const cost = order === 'self' ? entry.selfUs : entry.inclusiveUs;
      item.description = `${formatMicros(cost)} (${entry.hits})`;
      const fsPath = cdpUrlToPath(entry.file);
      item.tooltip = `${fsPath}:${entry.line}`;
      item.command = {
        command: 'vscode.open',
        title: vscode.l10n.t('Open'),
        arguments: [vscode.Uri.file(fsPath), { selection: new vscode.Range(entry.line - 1, 0, entry.line - 1, 0) }],
      };
      return item;
    },
    getChildren(node) {
      if (!current) return [];
      if (!node) {
        return [...current.entries].sort((a, b) => (order === 'self' ? b.selfUs - a.selfUs : b.inclusiveUs - a.inclusiveUs));
      }
      if ('kind' in node) return [];
      return node.callers.map((caller) => ({ kind: 'caller' as const, caller }));
    },
  };

  return {
    shown,
    disposables: [
      changed,
      decoType,
      vscode.window.createTreeView('openjs.profile', { treeDataProvider: tree, showCollapseAll: true }),
      vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(paint)),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        shown.delete(doc.uri.toString());
      }),

      vscode.commands.registerCommand('openjs.profileFile', async (uri?: vscode.Uri) => {
        if (!vscode.workspace.isTrusted) return;
        const target = uri ?? activeJsTsFile();
        if (!target) {
          void vscode.window.showInformationMessage(vscode.l10n.t('Open a JavaScript or TypeScript file to profile it.'));
          return;
        }
        const dir = await mkdtemp(join(tmpdir(), 'openjs-prof-'));
        const folder = vscode.workspace.getWorkspaceFolder(target) ?? activeFolder();
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Profiling with Node.js...') },
          () => new Promise<void>((resolve) => {
            execFile(
              nodeExecutable(target),
              ['--cpu-prof', `--cpu-prof-dir=${dir}`, target.fsPath],
              { cwd: folder?.uri.fsPath, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
              async () => {
                try {
                  const files = (await readdir(dir)).filter((f) => f.endsWith('.cpuprofile'));
                  if (files[0]) await loadFile(vscode.Uri.file(join(dir, files[0])));
                  else await rm(dir, { recursive: true, force: true }).catch(() => undefined);
                } catch {
                  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
                }
                resolve();
              },
            );
          }),
        );
      }),

      vscode.commands.registerCommand('openjs.openProfile', async (uri?: vscode.Uri) => {
        if (uri) {
          await loadFile(uri);
          return;
        }
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: { 'V8 CPU Profile': ['cpuprofile', 'json'] },
        });
        if (picked?.[0]) await loadFile(picked[0]);
      }),

      vscode.commands.registerCommand('openjs.profile.sortBySelf', () => {
        order = 'self';
        refreshAll();
      }),

      vscode.commands.registerCommand('openjs.profile.sortByInclusive', () => {
        order = 'inclusive';
        refreshAll();
      }),

      vscode.commands.registerCommand('openjs.profile.reload', async () => {
        if (currentUri) await loadFile(currentUri);
      }),

      vscode.commands.registerCommand('openjs.profile.close', () => {
        current = undefined;
        currentUri = undefined;
        entriesByPath.clear();
        refreshAll();
      }),
    ],
  };
}
