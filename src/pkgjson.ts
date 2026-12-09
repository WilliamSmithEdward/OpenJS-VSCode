/**
 * `package.json` intelligence: Run CodeLenses above each script in `"scripts"`
 * and installed dependency version hovers from `node_modules/<pkg>/package.json`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

const PKG_SELECTOR: vscode.DocumentSelector = { pattern: '**/package.json' };

export function registerPkgJson(): vscode.Disposable[] {
  return [
    vscode.languages.registerCodeLensProvider(PKG_SELECTOR, {
      provideCodeLenses(document) {
        if (!vscode.workspace.isTrusted) return [];
        const text = document.getText();
        const lenses: vscode.CodeLens[] = [];
        const scriptsMatch = /"scripts"\s*:\s*\{([\s\S]*?)\}/.exec(text);
        if (!scriptsMatch) return lenses;
        const blockStart = scriptsMatch.index + scriptsMatch[0].indexOf('{') + 1;
        const body = scriptsMatch[1];
        const entryRe = /"([^"]+)"\s*:\s*"/g;
        let m: RegExpExecArray | null;
        while ((m = entryRe.exec(body)) !== null) {
          const pos = document.positionAt(blockStart + m.index);
          lenses.push(
            new vscode.CodeLens(new vscode.Range(pos, pos), {
              title: vscode.l10n.t('$(play) Run {0}', m[1]),
              command: 'openjs.runPkgScript',
              arguments: [document.uri, m[1]],
            }),
          );
        }
        return lenses;
      },
    }),

    vscode.languages.registerHoverProvider(PKG_SELECTOR, {
      provideHover(document, position) {
        const range = document.getWordRangeAtPosition(position, /"(@?[^"]+)"/);
        if (!range) return undefined;
        const pkgName = document.getText(range).replace(/^"|"$/g, '');
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        if (!folder) return undefined;
        const pkgFile = join(folder.uri.fsPath, 'node_modules', pkgName, 'package.json');
        if (!existsSync(pkgFile)) return undefined;
        try {
          const data = JSON.parse(readFileSync(pkgFile, 'utf8')) as { version?: string; description?: string };
          const md = new vscode.MarkdownString();
          md.appendMarkdown(`**${pkgName}** \`${data.version ?? 'unknown'}\``);
          if (data.description) md.appendMarkdown(`\n\n${data.description}`);
          return new vscode.Hover(md, range);
        } catch {
          return undefined;
        }
      },
    }),

    vscode.commands.registerCommand('openjs.runPkgScript', async (uri: vscode.Uri, scriptName: string) => {
      if (!vscode.workspace.isTrusted) return;
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const task = new vscode.Task(
        { type: 'openjs', task: `script:${scriptName}` },
        folder ?? vscode.TaskScope.Workspace,
        `npm run ${scriptName}`,
        'OpenJS',
        new vscode.ProcessExecution(npmBin, ['run', scriptName], { cwd: folder?.uri.fsPath }),
      );
      await vscode.tasks.executeTask(task);
    }),
  ];
}
