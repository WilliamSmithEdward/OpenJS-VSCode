/**
 * VS Code Test Explorer adapter for Vitest, Jest, and built-in `node --test`,
 * supporting Run, Debug, Coverage, and Profile run profiles plus per-test
 * TAP outcome parsing.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { discoverTests, isTestFilePath, parseTapOutput, parseVitestJestJson } from './core/testrunner';
import { activeFolder, nodeExecutable } from './launchpad';
import { rangeOf, type Workspace } from './workspace';

type Mode = 'run' | 'debug' | 'coverage' | 'profile';

export function registerTesting(workspace: Workspace): { disposables: vscode.Disposable[]; testCount: () => number } {
  const controller = vscode.tests.createTestController('openjs', 'OpenJS Tests');

  const refreshFile = async (uri: vscode.Uri): Promise<void> => {
    if (!isTestFilePath(uri.fsPath)) return;
    const doc = await workspace.docAt(uri.toString());
    if (!doc) return;
    const tests = discoverTests(doc.program);
    if (tests.length === 0) {
      controller.items.delete(uri.toString());
      return;
    }
    const fileItem = controller.createTestItem(uri.toString(), workspace.relPathFor(uri), uri);
    const byId = new Map<string, vscode.TestItem>();
    for (const t of tests) {
      const item = controller.createTestItem(`${uri.toString()}::${t.id}`, t.label, uri);
      item.range = rangeOf(doc, { start: t.start, end: t.end });
      byId.set(t.id, item);
      if (t.parentId && byId.has(t.parentId)) {
        byId.get(t.parentId)!.children.add(item);
      } else {
        fileItem.children.add(item);
      }
    }
    controller.items.add(fileItem);
  };

  const refreshAll = async (): Promise<void> => {
    const active = new Set<string>();
    const uris: vscode.Uri[] = [];
    for (const uri of workspace.index.files.keys()) {
      if (workspace.isStub(uri)) continue;
      const parsed = vscode.Uri.parse(uri);
      if (parsed.scheme === 'file' && isTestFilePath(parsed.fsPath)) {
        active.add(uri);
        uris.push(parsed);
      }
    }
    const stale: string[] = [];
    controller.items.forEach((item) => {
      if (!active.has(item.id)) stale.push(item.id);
    });
    for (const id of stale) controller.items.delete(id);
    for (let i = 0; i < uris.length; i += 32) {
      await Promise.all(uris.slice(i, i + 32).map(refreshFile));
    }
  };

  const collectLeaves = (items: readonly vscode.TestItem[]): vscode.TestItem[] => {
    const out: vscode.TestItem[] = [];
    const visit = (item: vscode.TestItem): void => {
      if (item.children.size === 0) out.push(item);
      else item.children.forEach(visit);
    };
    items.forEach(visit);
    return out;
  };

  const resolveRunner = (cwd: string, mode: Mode): { kind: 'custom' | 'vitest' | 'jest' | 'node'; cmd: string; args: string[] } => {
    const custom = vscode.workspace.getConfiguration('openjs.test').get<string>('command', '').trim();
    if (custom) {
      const parts = custom.split(/\s+/);
      return { kind: 'custom', cmd: parts[0], args: parts.slice(1) };
    }
    const binExt = process.platform === 'win32' ? '.cmd' : '';
    const vitest = join(cwd, 'node_modules', '.bin', `vitest${binExt}`);
    if (existsSync(vitest)) return { kind: 'vitest', cmd: vitest, args: mode === 'coverage' ? ['run', '--reporter=json', '--coverage'] : ['run', '--reporter=json'] };
    const jest = join(cwd, 'node_modules', '.bin', `jest${binExt}`);
    if (existsSync(jest)) return { kind: 'jest', cmd: jest, args: mode === 'coverage' ? ['--json', '--coverage'] : ['--json'] };
    return { kind: 'node', cmd: nodeExecutable(), args: mode === 'coverage' ? ['--test', '--experimental-test-coverage', '--test-reporter=tap'] : ['--test', '--test-reporter=tap'] };
  };

  const runHandler = async (request: vscode.TestRunRequest, token: vscode.CancellationToken, mode: Mode): Promise<void> => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Running tests is disabled in an untrusted workspace.'));
      return;
    }
    const run = controller.createTestRun(request);
    const roots: vscode.TestItem[] = [];
    if (request.include) request.include.forEach((i) => roots.push(i));
    else controller.items.forEach((i) => roots.push(i));
    const leaves = collectLeaves(roots);
    leaves.forEach((i) => run.enqueued(i));

    const cwd = activeFolder()?.uri.fsPath ?? process.cwd();
    const targetFile = roots[0]?.uri?.fsPath;

    if (mode === 'debug') {
      if (targetFile) {
        await vscode.debug.startDebugging(activeFolder(), {
          type: 'openjs',
          request: 'launch',
          name: 'Debug JS/TS Tests',
          program: targetFile,
          runtimeArgs: ['--test'],
          cwd,
        });
      }
      run.end();
      return;
    }

    if (mode === 'profile') {
      if (targetFile) {
        const dir = await mkdtemp(join(tmpdir(), 'openjs-test-prof-'));
        await new Promise<void>((resolve) => {
          execFile(
            nodeExecutable(),
            ['--cpu-prof', `--cpu-prof-dir=${dir}`, '--test', targetFile],
            { cwd, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
            async () => {
              try {
                const files = (await readdir(dir)).filter((f) => f.endsWith('.cpuprofile'));
                if (files[0]) {
                  await vscode.commands.executeCommand('openjs.openProfile', vscode.Uri.file(join(dir, files[0])));
                } else {
                  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
                }
              } catch {
                await rm(dir, { recursive: true, force: true }).catch(() => undefined);
              }
              resolve();
            },
          );
        });
      }
      run.end();
      return;
    }

    const runner = resolveRunner(cwd, mode);
    for (const root of roots) {
      if (token.isCancellationRequested) break;
      const rootLeaves = collectLeaves([root]);
      rootLeaves.forEach((i) => run.started(i));
      const filePath = root.uri?.fsPath;
      const args = [...runner.args];
      if (root.id.includes('::')) {
        if (runner.kind === 'vitest' || runner.kind === 'jest') {
          args.push('-t', root.label);
        } else if (runner.kind === 'node') {
          args.push(`--test-name-pattern=${root.label}`);
        }
      }
      if (filePath) args.push(filePath);
      const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
      const res = await new Promise<{ ok: boolean; stdout: string }>((resolve) => {
        const proc = spawn(runner.cmd, args, { cwd, shell: process.platform === 'win32' && runner.cmd.endsWith('.cmd') });
        const chunks: Buffer[] = [];
        let bufferedBytes = 0;
        const cancel = token.onCancellationRequested(() => proc.kill());
        proc.stdout?.on('data', (d: Buffer) => {
          if (bufferedBytes < MAX_STDOUT_BYTES) {
            chunks.push(d);
            bufferedBytes += d.byteLength;
          }
          run.appendOutput(d.toString('utf8').replace(/\r?\n/g, '\r\n'));
        });
        proc.stderr?.on('data', (d: Buffer) => run.appendOutput(d.toString('utf8').replace(/\r?\n/g, '\r\n')));
        proc.on('close', (code) => {
          cancel.dispose();
          resolve({ ok: code === 0, stdout: Buffer.concat(chunks).toString('utf8') });
        });
        proc.on('error', () => {
          cancel.dispose();
          resolve({ ok: false, stdout: '' });
        });
      });

      const jsonOutcomes = parseVitestJestJson(res.stdout);
      const outcomes = jsonOutcomes.length > 0 ? jsonOutcomes : parseTapOutput(res.stdout);
      if (outcomes.length > 0) {
        const byLabel = new Map(outcomes.map((o) => [o.label, o]));
        for (const leaf of rootLeaves) {
          const hit = byLabel.get(leaf.label);
          if (hit?.outcome === 'passed') run.passed(leaf);
          else if (hit?.outcome === 'skipped') run.skipped(leaf);
          else if (hit?.outcome === 'failed') run.failed(leaf, new vscode.TestMessage(hit.message ?? vscode.l10n.t('Test failed')));
          else if (res.ok) run.passed(leaf);
          else run.failed(leaf, new vscode.TestMessage(vscode.l10n.t('Test run failed')));
        }
      } else {
        for (const leaf of rootLeaves) {
          if (res.ok) run.passed(leaf);
          else run.failed(leaf, new vscode.TestMessage(vscode.l10n.t('Test run failed')));
        }
      }
    }
    run.end();
  };

  const profiles = [
    controller.createRunProfile(vscode.l10n.t('Run Tests'), vscode.TestRunProfileKind.Run, (r, t) => runHandler(r, t, 'run'), true),
    controller.createRunProfile(vscode.l10n.t('Debug Tests'), vscode.TestRunProfileKind.Debug, (r, t) => runHandler(r, t, 'debug'), false),
    controller.createRunProfile(vscode.l10n.t('Coverage'), vscode.TestRunProfileKind.Coverage, (r, t) => runHandler(r, t, 'coverage'), false),
    controller.createRunProfile(vscode.l10n.t('Profile Tests'), vscode.TestRunProfileKind.Run, (r, t) => runHandler(r, t, 'profile'), false),
  ];

  const testCount = (): number => {
    let total = 0;
    const count = (col: vscode.TestItemCollection): void => {
      col.forEach((item) => {
        if (item.children.size === 0) total++;
        else count(item.children);
      });
    };
    count(controller.items);
    return total;
  };

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let refreshQueued = false;

  const scheduleRefresh = (): void => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      if (refreshing) {
        refreshQueued = true;
        return;
      }
      refreshing = true;
      try {
        do {
          refreshQueued = false;
          await refreshAll();
        } while (refreshQueued);
      } finally {
        refreshing = false;
      }
    }, 300);
  };

  void workspace.ready.then(refreshAll);

  return {
    testCount,
    disposables: [
      controller,
      ...profiles,
      { dispose: () => clearTimeout(refreshTimer) },
      workspace.onDidChange(() => scheduleRefresh()),
    ],
  };
}
