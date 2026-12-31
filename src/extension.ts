import * as vscode from 'vscode';
import { registerDebugger } from './debugger';
import { registerLaunchpad } from './launchpad';
import { registerMcp } from './mcp';
import { registerMove } from './move';
import { registerPaste } from './paste';
import { registerPkgJson } from './pkgjson';
import { registerProfiler } from './profiler';
import { registerProviders, registerTodos } from './providers';
import { registerSettingsPage } from './settings';
import { registerTesting } from './testing';
import { registerTools } from './tools';
import { isJsTsDocument, Workspace } from './workspace';

/** Typed API exposed for the VS Code host integration test suite. */
export interface OpenJsApi {
  ready(): Promise<void>;
  stats(): { files: number; symbols: number };
  todos(uri: vscode.Uri): vscode.Range[];
  profileCosts(uri: vscode.Uri): string[];
  testCount(): number;
  settingsOpen(): boolean;
  mcpEndpoint(): Promise<{ url: string; token: string } | undefined>;
}

export function activate(context: vscode.ExtensionContext): OpenJsApi {
  const log = vscode.window.createOutputChannel('OpenJS', { log: true });
  const workspace = new Workspace(vscode.Uri.joinPath(context.extensionUri, 'stubs'), log);
  const tools = registerTools(log);
  const todos = registerTodos(workspace);
  const profiler = registerProfiler();
  const testing = registerTesting(workspace);
  const paste = registerPaste(workspace);
  const settings = registerSettingsPage();
  const mcp = registerMcp(workspace, String(context.extension.packageJSON?.version ?? '0.0.0'), log);

  context.subscriptions.push(
    log,
    workspace,
    ...registerProviders(workspace, tools),
    ...tools.disposables,
    ...todos.disposables,
    ...registerLaunchpad(workspace, log),
    ...mcp.disposables,
    ...registerDebugger(),
    ...profiler.disposables,
    ...testing.disposables,
    ...paste.disposables,
    ...settings.disposables,
    ...registerMove(workspace),
    ...registerPkgJson(),
    vscode.commands.registerCommand('openjs.reindex', () => workspace.scan()),
    vscode.commands.registerCommand('openjs.showLog', () => log.show()),
    vscode.commands.registerCommand('openjs.openBuiltinExtension', () =>
      vscode.commands.executeCommand('workbench.extensions.search', '@builtin typescript-language-features')),
  );

  const builtinActive = Boolean(vscode.extensions.getExtension('vscode.typescript-language-features'));
  void vscode.commands.executeCommand('setContext', 'openjs.builtinDisabled', !builtinActive);
  let builtinNoticeShown = false;
  const maybeShowBuiltinNotice = (): void => {
    if (builtinNoticeShown || !builtinActive || context.globalState.get<boolean>('openjs.dismissBuiltinNotice', false)) {
      return;
    }
    if (workspace.counts().files === 0 && !vscode.workspace.textDocuments.some(isJsTsDocument)) {
      return;
    }
    builtinNoticeShown = true;
    const disable = vscode.l10n.t('Disable Built-in Features');
    const dismiss = vscode.l10n.t("Don't Show Again");
    void vscode.window.showInformationMessage(
      vscode.l10n.t('VS Code built-in JS/TS language features are enabled and may cause duplicate definitions, hovers, and references alongside OpenJS.'),
      disable,
      dismiss,
    ).then((choice) => {
      if (choice === disable) {
        void vscode.commands.executeCommand('openjs.openBuiltinExtension');
      } else if (choice === dismiss) {
        void context.globalState.update('openjs.dismissBuiltinNotice', true);
      }
    });
  };
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (isJsTsDocument(doc)) maybeShowBuiltinNotice();
    }),
  );

  void workspace.scan().then(() => maybeShowBuiltinNotice());

  return {
    ready: () => workspace.ready,
    stats: () => ({ files: workspace.index.files.size, symbols: workspace.index.symbolCount }),
    todos: (uri) => todos.shown.get(uri.toString()) ?? [],
    profileCosts: (uri) => profiler.shown.get(uri.toString()) ?? [],
    testCount: () => testing.testCount(),
    settingsOpen: () => settings.isOpen(),
    mcpEndpoint: () => mcp.endpoint(),
  };
}
