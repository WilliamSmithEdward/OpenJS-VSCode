/**
 * Node.js runtime discovery, rich status bar, and the data-driven OpenJS
 * Activity Bar Launchpad view + run/REPL/Go-to-Test commands.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import { companionPaths, isTestFilePath, starterTestSource } from './core/testrunner';
import { SELECTOR } from './providers';
import { isJsTsDocument, type Workspace } from './workspace';

interface Action {
  label: string;
  tip: string;
  icon: string;
  command: string;
  args?: unknown[];
  onFile?: boolean;
}

export const GROUPS: { label: string; actions: Action[] }[] = [
  {
    label: 'Run',
    actions: [
      { label: 'Run Current File', tip: 'Runs the active JavaScript or TypeScript file with Node.js.', icon: 'play', command: 'openjs.runFile', onFile: true },
      { label: 'Start Node.js REPL', tip: 'Opens an interactive Node.js REPL terminal.', icon: 'terminal', command: 'openjs.startRepl' },
    ],
  },
  {
    label: 'Debug',
    actions: [
      { label: 'Debug Current File', tip: 'Step debugs the active file using the built-in zero-dependency V8 Inspector adapter.', icon: 'debug-alt', command: 'openjs.debugFile', onFile: true },
    ],
  },
  {
    label: 'Profile',
    actions: [
      { label: 'Profile Current File', tip: 'Profiles the active file with V8 --cpu-prof and shows hot lines in the editor.', icon: 'dashboard', command: 'openjs.profileFile', onFile: true },
      { label: 'Open V8 CPU Profile...', tip: 'Opens a V8 .cpuprofile file in the Profile view.', icon: 'folder-opened', command: 'openjs.openProfile' },
    ],
  },
  {
    label: 'Test',
    actions: [
      { label: 'Run All Tests', tip: 'Runs all discovered Vitest, Jest, and node --test suites in the Testing view.', icon: 'run-all', command: 'testing.runAll' },
      { label: 'Go to Test', tip: 'Switches between a JS/TS file and its companion test file, or offers to create one.', icon: 'go-to-file', command: 'openjs.goToTest', onFile: true },
      { label: 'Open Test Explorer', tip: 'Focuses the Testing view.', icon: 'beaker', command: 'workbench.view.testing.focus' },
    ],
  },
  {
    label: 'npm',
    actions: [
      { label: 'Install', tip: 'Runs npm install in the workspace folder.', icon: 'cloud-download', command: 'openjs.npm', args: ['install'] },
      { label: 'Update', tip: 'Runs npm update in the workspace folder.', icon: 'sync', command: 'openjs.npm', args: ['update'] },
      { label: 'Run Script...', tip: 'Picks and runs a script from package.json.', icon: 'play-circle', command: 'openjs.npm', args: ['run'] },
    ],
  },
  {
    label: 'Workspace',
    actions: [
      { label: 'Organize Imports', tip: 'Sorts and removes unused imports in the active file.', icon: 'list-ordered', command: 'openjs.organizeImports', onFile: true },
      { label: 'Format JS/TS Files...', tip: 'Formats JavaScript and TypeScript files in the workspace.', icon: 'wand', command: 'openjs.formatFiles' },
      { label: 'Analyse Workspace', tip: 'Runs configured project analyzers (ESLint, Biome, Oxlint, tsc) over the workspace.', icon: 'checklist', command: 'openjs.analyseWorkspace' },
      { label: 'Find Unused & Dead Code', tip: 'Audits the workspace for unused exports, unreferenced files, and dead local code.', icon: 'search', command: 'openjs.findUnused' },
      { label: 'Reindex Workspace', tip: 'Rebuilds the workspace, tsconfig.json, @types, and stdlib symbol index.', icon: 'refresh', command: 'openjs.reindex' },
      { label: 'Open Settings', tip: 'Opens the OpenJS Settings page.', icon: 'gear', command: 'openjs.openSettings' },
      { label: 'Show Log', tip: 'Shows the OpenJS output log.', icon: 'output', command: 'openjs.showLog' },
      { label: 'Get Started', tip: 'Opens the OpenJS walkthrough: runtime, debugging, and tests.', icon: 'mortar-board', command: 'workbench.action.openWalkthrough', args: ['WilliamSmithE.openjs#openjs.start', false] },
    ],
  },
];

type Row =
  | { group: (typeof GROUPS)[number] }
  | { action: Action }
  | { status: string; detail: string; icon: string; tooltip?: string; warn?: boolean; action?: Action };

export function activeFolder(): vscode.WorkspaceFolder | undefined {
  const active = vscode.window.activeTextEditor?.document.uri;
  return (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
}

export function nodeExecutable(scope?: vscode.Uri): string {
  const configured = vscode.workspace.getConfiguration('openjs.node', scope).get<string>('executable', '').trim();
  return configured || 'node';
}

export function detectPackageManager(cwd?: string): { name: 'pnpm' | 'yarn' | 'bun' | 'npm'; bin: string } {
  const win = process.platform === 'win32';
  if (cwd) {
    if (existsSync(join(cwd, 'pnpm-lock.yaml'))) return { name: 'pnpm', bin: win ? 'pnpm.cmd' : 'pnpm' };
    if (existsSync(join(cwd, 'yarn.lock'))) return { name: 'yarn', bin: win ? 'yarn.cmd' : 'yarn' };
    if (existsSync(join(cwd, 'bun.lock')) || existsSync(join(cwd, 'bun.lockb'))) return { name: 'bun', bin: 'bun' };
  }
  return { name: 'npm', bin: win ? 'npm.cmd' : 'npm' };
}

export function activeJsTsFile(resource?: vscode.Uri): vscode.Uri | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  const uri = resource ?? (doc && isJsTsDocument(doc) ? doc.uri : undefined);
  return uri?.scheme === 'file' ? uri : undefined;
}

function probeNodeVersion(exe: string): Promise<string | undefined> {
  if (!vscode.workspace.isTrusted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(exe, ['-v'], { timeout: 4000 }, (err, stdout) => {
      resolve(err ? undefined : stdout.trim());
    });
  });
}

export function registerLaunchpad(workspace: Workspace, log: vscode.LogOutputChannel): vscode.Disposable[] {
  const changed = new vscode.EventEmitter<void>();
  let detectedVersion: string | undefined;
  let activeExe = nodeExecutable();
  let probedNode = false;

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'openjs.openSettings';

  const targetStatus = vscode.languages.createLanguageStatusItem('openjs.target', SELECTOR);
  targetStatus.name = vscode.l10n.t('JS/TS Target');
  targetStatus.command = { title: vscode.l10n.t('Open Settings'), command: 'openjs.openSettings' };
  const indexStatus = vscode.languages.createLanguageStatusItem('openjs.index', SELECTOR);
  indexStatus.name = vscode.l10n.t('OpenJS Index');
  indexStatus.command = { title: vscode.l10n.t('Reindex'), command: 'openjs.reindex' };

  const hasJsTsActivity = (): boolean =>
    workspace.counts().files > 0 || vscode.workspace.textDocuments.some(isJsTsDocument);

  const refreshStatus = async (): Promise<void> => {
    probedNode = true;
    activeExe = nodeExecutable();
    detectedVersion = await probeNodeVersion(activeExe);
    updateStatusUi();
  };

  const updateStatusUi = (): void => {
    const active = hasJsTsActivity();
    const configuredTarget = vscode.workspace.getConfiguration('openjs.js').get<string>('target', '').trim();
    const target = configuredTarget || workspace.index.tsconfig.target || 'ES2025';
    const label = detectedVersion ? `Node ${detectedVersion}` : vscode.l10n.t('Node.js not found');
    const icon = workspace.indexing ? '$(sync~spin)' : detectedVersion ? '$(symbol-namespace)' : '$(warning)';
    const counts = workspace.counts();
    const indexed = workspace.indexing
      ? vscode.l10n.t('Indexing workspace...')
      : vscode.l10n.t('{0} files, {1} symbols', counts.files, counts.symbols);
    const stubNote = !workspace.indexing && counts.stubFiles > 0
      ? ` (${vscode.l10n.t('+{0} built-in stubs, {1} symbols', counts.stubFiles, counts.stubSymbols)})`
      : '';
    statusBar.text = `${icon} OpenJS (${target})`;
    statusBar.tooltip = new vscode.MarkdownString(
      `**OpenJS** (${target})\n\n`
      + `${label} (\`${activeExe}\`)\n\n`
      + `${indexed}${stubNote}\n\n`
      + `_${vscode.l10n.t('Click to open OpenJS Settings')}_`,
    );
    if (active) {
      statusBar.show();
      if (!probedNode) void refreshStatus();
    } else {
      statusBar.hide();
    }
    targetStatus.text = target;
    targetStatus.detail = configuredTarget
      ? vscode.l10n.t('From openjs.js.target')
      : workspace.index.tsconfig.target
        ? vscode.l10n.t('From tsconfig.json')
        : vscode.l10n.t('Default');
    indexStatus.busy = workspace.indexing;
    indexStatus.text = workspace.indexing ? vscode.l10n.t('Indexing') : indexed;
    indexStatus.detail = !workspace.indexing && counts.stubFiles > 0
      ? vscode.l10n.t('+{0} built-in stubs, {1} symbols', counts.stubFiles, counts.stubSymbols)
      : undefined;
    void vscode.commands.executeCommand('setContext', 'openjs.nodeFound', Boolean(detectedVersion));
    changed.fire();
  };

  updateStatusUi();

  const needsTrust = new Set(['openjs.runFile', 'openjs.startRepl', 'openjs.debugFile', 'openjs.profileFile', 'openjs.analyseWorkspace', 'openjs.npm']);
  const settingsAction = GROUPS.find((g) => g.label === 'Workspace')?.actions.find((a) => a.command === 'openjs.openSettings');
  const manageTrust: Action = { label: 'Manage Workspace Trust', tip: 'Manage workspace trust settings.', icon: 'shield', command: 'workbench.trust.manage' };

  const tree: vscode.TreeDataProvider<Row> = {
    onDidChangeTreeData: changed.event,
    getChildren(row) {
      if (!row) {
        if (!probedNode) void refreshStatus();
        const counts = workspace.counts();
        const statusRows: Row[] = [
          {
            status: vscode.l10n.t('Index'),
            detail: workspace.indexing
              ? vscode.l10n.t('indexing...')
              : vscode.l10n.t('{0} files, {1} symbols', counts.files, counts.symbols),
            icon: workspace.indexing ? 'sync~spin' : 'database',
            tooltip: !workspace.indexing && counts.stubFiles > 0
              ? vscode.l10n.t('{0} workspace files, {1} symbols (+{2} built-in stubs, {3} symbols)', counts.files, counts.symbols, counts.stubFiles, counts.stubSymbols)
              : vscode.l10n.t('The symbols OpenJS knows of, from the workspace, @types, and bundled stubs.'),
          },
          detectedVersion
            ? {
                status: 'Node.js',
                detail: detectedVersion,
                icon: 'pass',
                tooltip: `${activeExe} -v`,
                action: settingsAction,
              }
            : vscode.workspace.isTrusted
              ? {
                  status: 'Node.js',
                  detail: vscode.l10n.t('not found'),
                  icon: 'warning',
                  warn: true,
                  tooltip: vscode.l10n.t("The Node.js executable '{0}' did not run. Select to open OpenJS Settings.", activeExe),
                  action: settingsAction,
                }
              : {
                  status: 'Node.js',
                  detail: vscode.l10n.t('off in an untrusted workspace'),
                  icon: 'shield',
                  warn: true,
                  tooltip: vscode.l10n.t('Node.js is not run until the workspace is trusted. Select to manage workspace trust.'),
                  action: manageTrust,
                },
        ];
        return [...statusRows, ...GROUPS.map((group) => ({ group }))];
      }
      if ('group' in row) {
        return row.group.actions.map((action) => ({ action }));
      }
      return [];
    },
    getTreeItem(row) {
      if ('status' in row) {
        const item = new vscode.TreeItem(row.status, vscode.TreeItemCollapsibleState.None);
        item.description = row.detail;
        item.tooltip = [`${row.status}: ${row.detail}`, row.tooltip].filter(Boolean).join('\n');
        item.accessibilityInformation = { label: `${row.status}: ${row.detail}` };
        item.iconPath = new vscode.ThemeIcon(row.icon, row.warn ? new vscode.ThemeColor('problemsWarningIcon.foreground') : undefined);
        if (row.action) {
          item.command = { command: row.action.command, title: row.status, arguments: row.action.args };
        }
        return item;
      }
      if ('group' in row) {
        const group = new vscode.TreeItem(vscode.l10n.t(row.group.label), vscode.TreeItemCollapsibleState.Collapsed);
        group.id = `group:${row.group.label}`;
        return group;
      }
      const label = vscode.l10n.t(row.action.label);
      const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
      const locked = needsTrust.has(row.action.command) && !vscode.workspace.isTrusted;
      const file = row.action.onFile ? activeJsTsFile()?.path.split('/').pop() : undefined;
      item.description = locked ? vscode.l10n.t('needs trust') : row.action.onFile ? file ?? vscode.l10n.t('no JS/TS file open') : undefined;
      item.tooltip = [
        item.description ? `${label} (${item.description as string})` : label,
        vscode.l10n.t(row.action.tip),
        locked ? vscode.l10n.t('Turned off until the workspace is trusted.') : '',
      ].filter(Boolean).join('\n');
      item.iconPath = new vscode.ThemeIcon(row.action.icon);
      item.command = { command: row.action.command, title: label, arguments: row.action.args };
      return item;
    },
  };

  return [
    changed,
    statusBar,
    targetStatus,
    indexStatus,
    workspace.onDidChange(() => updateStatusUi()),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (isJsTsDocument(doc)) updateStatusUi();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => updateStatusUi()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (hasJsTsActivity() || probedNode) void refreshStatus();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('openjs.node')) void refreshStatus();
      else if (e.affectsConfiguration('openjs.js.target')) updateStatusUi();
    }),
    vscode.window.registerTreeDataProvider('openjs.launchpad', tree),

    vscode.commands.registerCommand('openjs.runFile', async (uri?: vscode.Uri) => {
      if (!vscode.workspace.isTrusted) {
        void vscode.window.showWarningMessage(vscode.l10n.t('Running JS/TS is disabled in an untrusted workspace.'));
        return;
      }
      const target = activeJsTsFile(uri);
      if (!target) {
        void vscode.window.showInformationMessage(vscode.l10n.t('Open a JavaScript or TypeScript file to run it.'));
        return;
      }
      await vscode.workspace.textDocuments.find((d) => d.uri.toString() === target.toString())?.save();
      const folder = vscode.workspace.getWorkspaceFolder(target) ?? activeFolder();
      const rel = vscode.workspace.asRelativePath(target, false);
      const exe = nodeExecutable(target);
      log.info(`Running ${rel} with ${exe}`);
      const task = new vscode.Task(
        { type: 'openjs', task: `run:${rel}` },
        folder ?? vscode.TaskScope.Workspace,
        vscode.l10n.t('Run {0}', rel),
        'OpenJS',
        new vscode.ProcessExecution(exe, [target.fsPath], { cwd: folder?.uri.fsPath }),
      );
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true };
      await vscode.tasks.executeTask(task);
    }),

    vscode.commands.registerCommand('openjs.startRepl', () => {
      if (!vscode.workspace.isTrusted) return;
      const term = vscode.window.createTerminal({ name: 'Node.js REPL', shellPath: nodeExecutable() });
      term.show();
    }),

    vscode.commands.registerCommand('openjs.npm', async (sub?: string) => {
      if (!vscode.workspace.isTrusted) {
        void vscode.window.showWarningMessage(vscode.l10n.t('Running npm is disabled in an untrusted workspace.'));
        return;
      }
      const folder = activeFolder();
      if (!folder) {
        void vscode.window.showWarningMessage(vscode.l10n.t('Open a workspace folder to run npm.'));
        return;
      }
      const pm = detectPackageManager(folder.uri.fsPath);
      let args: string[];
      let label: string;
      if (sub === 'install' || sub === 'update') {
        const subCmd = sub === 'update' && pm.name === 'yarn' ? 'upgrade' : sub;
        args = [subCmd];
        label = `${pm.name} ${subCmd}`;
      } else {
        const pkgPath = join(folder.uri.fsPath, 'package.json');
        let scripts: Record<string, string> = {};
        if (existsSync(pkgPath)) {
          try {
            const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
            if (parsed.scripts && typeof parsed.scripts === 'object') scripts = parsed.scripts;
          } catch {
            // ignore malformed package.json
          }
        }
        const names = Object.keys(scripts);
        if (names.length === 0) {
          void vscode.window.showInformationMessage(vscode.l10n.t('No scripts found in package.json.'));
          return;
        }
        const picked = await vscode.window.showQuickPick(
          names.map((n) => ({ label: n, description: scripts[n] })),
          { title: vscode.l10n.t('Run npm Script'), placeHolder: vscode.l10n.t('Select a script from package.json') },
        );
        if (!picked) return;
        args = ['run', picked.label];
        label = `${pm.name} run ${picked.label}`;
      }
      const task = new vscode.Task(
        { type: 'openjs', task: label },
        folder,
        label,
        'OpenJS',
        new vscode.ShellExecution(pm.bin, args, { cwd: folder.uri.fsPath }),
      );
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true };
      await vscode.tasks.executeTask(task);
    }),

    vscode.commands.registerCommand('openjs.goToTest', async (resource?: vscode.Uri) => {
      const target = activeJsTsFile(resource);
      const folder = target ? vscode.workspace.getWorkspaceFolder(target) : activeFolder();
      if (!target || !folder) return;
      const rel = workspace.relPathFor(target);
      const candidates = companionPaths(rel);
      for (const candidate of candidates) {
        const full = join(folder.uri.fsPath, candidate);
        if (existsSync(full)) {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
          await vscode.window.showTextDocument(doc);
          return;
        }
      }
      if (!isTestFilePath(rel) && candidates[0]) {
        const create = vscode.l10n.t('Create Test File');
        const choice = await vscode.window.showInformationMessage(
          vscode.l10n.t('No test file found for {0}. Create {1}?', basename(rel), candidates[0]),
          create,
        );
        if (choice === create) {
          const testUri = vscode.Uri.file(join(folder.uri.fsPath, candidates[0]));
          const stem = basename(rel).replace(/\.[cm]?[jt]sx?$/i, '');
          await vscode.workspace.fs.writeFile(testUri, new TextEncoder().encode(starterTestSource(`./${stem}`, stem)));
          const doc = await vscode.workspace.openTextDocument(testUri);
          await vscode.window.showTextDocument(doc);
        }
      } else {
        void vscode.window.showInformationMessage(vscode.l10n.t('No companion test or source file found.'));
      }
    }),
  ];
}
