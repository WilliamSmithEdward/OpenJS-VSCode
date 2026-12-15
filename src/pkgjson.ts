/**
 * `package.json` intelligence: Run CodeLenses above each script in `"scripts"`
 * and installed dependency version hovers from `node_modules/<pkg>/package.json`.
 */
import { access, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { findPackageJsonScripts } from './core/tsconfig';
import { detectPackageManager } from './launchpad';

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

const PKG_SELECTOR: vscode.DocumentSelector = { pattern: '**/package.json' };
const TSCONFIG_SELECTOR: vscode.DocumentSelector = { pattern: '**/{tsconfig,jsconfig}*.json' };

export function registerPkgJson(): vscode.Disposable[] {
  return [
    vscode.languages.registerCodeLensProvider(PKG_SELECTOR, {
      provideCodeLenses(document) {
        if (!vscode.workspace.isTrusted) return [];
        const text = document.getText();
        const lenses: vscode.CodeLens[] = [];
        for (const entry of findPackageJsonScripts(text)) {
          const pos = document.positionAt(entry.offset);
          lenses.push(
            new vscode.CodeLens(new vscode.Range(pos, pos), {
              title: vscode.l10n.t('$(play) Run {0}', entry.name),
              command: 'openjs.runPkgScript',
              arguments: [document.uri, entry.name],
            }),
          );
        }
        return lenses;
      },
    }),

    vscode.languages.registerHoverProvider(PKG_SELECTOR, {
      async provideHover(document, position) {
        const range = document.getWordRangeAtPosition(position, /"(@?[^"]+)"/);
        if (!range) return undefined;
        const pkgName = document.getText(range).replace(/^"|"$/g, '');
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        if (!folder) return undefined;
        const pkgDir = dirname(document.uri.fsPath);
        const localPkgFile = join(pkgDir, 'node_modules', pkgName, 'package.json');
        const rootPkgFile = join(folder.uri.fsPath, 'node_modules', pkgName, 'package.json');
        const pkgFile = (await pathExists(localPkgFile)) ? localPkgFile : rootPkgFile;
        if (!(await pathExists(pkgFile))) return undefined;
        try {
          const data = JSON.parse(await readFile(pkgFile, 'utf8')) as {
            version?: string;
            description?: string;
            license?: string;
            homepage?: string;
          };
          const md = new vscode.MarkdownString();
          const lic = typeof data.license === 'string' && data.license ? ` · ${data.license}` : '';
          md.appendMarkdown(`**${pkgName}** \`${data.version ?? 'unknown'}\`${lic}`);
          if (data.description) md.appendMarkdown(`\n\n${data.description}`);
          const links = [`[npm](https://www.npmjs.com/package/${encodeURIComponent(pkgName)})`];
          if (typeof data.homepage === 'string' && /^https?:\/\//i.test(data.homepage)) {
            links.push(`[Homepage](${data.homepage})`);
          }
          md.appendMarkdown(`\n\n${links.join(' · ')}`);
          return new vscode.Hover(md, range);
        } catch {
          return undefined;
        }
      },
    }),

    vscode.languages.registerDocumentLinkProvider(PKG_SELECTOR, {
      async provideDocumentLinks(document) {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        if (!folder) return [];
        const baseDir = dirname(document.uri.fsPath);
        const text = document.getText();
        const links: vscode.DocumentLink[] = [];
        const pathRe = /"(?:main|module|types|typings|icon|browser|svelte|source|default|import|require|node)"\s*:\s*"([^"]+)"|:\s*"(\.\/[^"]+)"/g;
        const seen = new Set<number>();
        let m: RegExpExecArray | null;
        while ((m = pathRe.exec(text)) !== null) {
          const rel = m[1] ?? m[2];
          if (!rel || /^https?:\/\//i.test(rel) || rel.includes('*')) continue;
          const full = join(baseDir, rel);
          if (!(await pathExists(full))) continue;
          const valOffset = m.index + m[0].lastIndexOf(rel);
          if (seen.has(valOffset)) continue;
          seen.add(valOffset);
          const range = new vscode.Range(document.positionAt(valOffset), document.positionAt(valOffset + rel.length));
          links.push(new vscode.DocumentLink(range, vscode.Uri.file(full)));
        }
        return links;
      },
    }),

    // Clickable `extends` and `references[].path` links in tsconfig.json / jsconfig.json
    vscode.languages.registerDocumentLinkProvider(TSCONFIG_SELECTOR, {
      async provideDocumentLinks(document) {
        const baseDir = dirname(document.uri.fsPath);
        const text = document.getText();
        const links: vscode.DocumentLink[] = [];
        const refRe = /"(?:extends|path)"\s*:\s*"([^"]+)"/g;
        let m: RegExpExecArray | null;
        while ((m = refRe.exec(text)) !== null) {
          const rel = m[1];
          if (!rel.startsWith('.')) continue;
          let full = join(baseDir, rel);
          const st = await stat(full).catch(() => undefined);
          if (st?.isDirectory()) {
            full = join(full, 'tsconfig.json');
          } else if (!st && !rel.endsWith('.json')) {
            full = `${full}.json`;
          }
          if (!(await pathExists(full))) continue;
          const valOffset = m.index + m[0].lastIndexOf(rel);
          const range = new vscode.Range(document.positionAt(valOffset), document.positionAt(valOffset + rel.length));
          links.push(new vscode.DocumentLink(range, vscode.Uri.file(full)));
        }
        return links;
      },
    }),

    vscode.commands.registerCommand('openjs.runPkgScript', async (uri: vscode.Uri, scriptName: string) => {
      if (!vscode.workspace.isTrusted) return;
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      const pkgDir = dirname(uri.fsPath);
      const pm = detectPackageManager(folder?.uri.fsPath ?? pkgDir);
      const task = new vscode.Task(
        { type: 'openjs', task: `script:${scriptName}` },
        folder ?? vscode.TaskScope.Workspace,
        `${pm.name} run ${scriptName}`,
        'OpenJS',
        new vscode.ProcessExecution(pm.bin, ['run', scriptName], { cwd: pkgDir }),
      );
      await vscode.tasks.executeTask(task);
    }),
  ];
}
