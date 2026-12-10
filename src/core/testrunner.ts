/**
 * AST-based test discovery for Vitest, Jest, and `node:test`, plus test/source
 * file pairing for Go to Test.
 */
import { walk, type CallExpr, type Program } from './ast';

export interface DiscoveredTest {
  id: string;
  label: string;
  kind: 'suite' | 'test';
  start: number;
  end: number;
  parentId?: string;
}

const SUITE_NAMES = new Set(['describe', 'suite', 'context']);
const TEST_NAMES = new Set(['it', 'test']);

export function isTestFilePath(filePath: string): boolean {
  return /(?:^|[\\/])(?:__tests__[\\/].+|\.(?:test|spec)|[^\\/]+\.(?:test|spec))\.[cm]?[jt]sx?$/i.test(filePath);
}

export function discoverTests(program: Program): DiscoveredTest[] {
  const out: DiscoveredTest[] = [];
  const suiteStack: { id: string; end: number }[] = [];

  walk(program, (node) => {
    while (suiteStack.length > 0 && node.start > suiteStack[suiteStack.length - 1].end) {
      suiteStack.pop();
    }
    if (node.kind !== 'Call') return;
    const call: CallExpr = node;
    let fnName: string | undefined;
    if (call.callee.kind === 'Ident') {
      fnName = call.callee.name;
    } else if (call.callee.kind === 'Member' && !call.callee.computed && call.callee.object.kind === 'Ident') {
      fnName = call.callee.object.name;
    } else if (
      call.callee.kind === 'Call' &&
      call.callee.callee.kind === 'Member' &&
      !call.callee.callee.computed &&
      call.callee.callee.object.kind === 'Ident'
    ) {
      // Parameterized tests: `it.each([...])('case %s', ...)` / `describe.each([...])(...)`
      fnName = call.callee.callee.object.name;
    }
    if (!fnName) return;

    const isSuite = SUITE_NAMES.has(fnName);
    const isTest = TEST_NAMES.has(fnName);
    if (!isSuite && !isTest) return;

    const first = call.args[0];
    if (!first || first.kind !== 'Literal' || (first.type !== 'string' && first.type !== 'template')) return;
    const label = first.raw.slice(1, -1);
    const parentId = suiteStack[suiteStack.length - 1]?.id;
    const id = parentId ? `${parentId} > ${label}` : label;

    out.push({
      id,
      label,
      kind: isSuite ? 'suite' : 'test',
      start: call.start,
      end: call.end,
      parentId,
    });

    if (isSuite) {
      suiteStack.push({ id, end: call.end });
    }
  });

  return out;
}

/** Suggests companion test or implementation file paths for Go to Test. */
export function companionPaths(relPath: string): string[] {
  const posix = relPath.replace(/\\/g, '/');
  const inTestsDir = /^(.*\/)?__tests__\/([^/]+?)(?:\.(test|spec))?(\.[cm]?[jt]sx?)$/i.exec(posix);
  if (inTestsDir) {
    const dir = inTestsDir[1] ?? '';
    return [`${dir}${inTestsDir[2]}${inTestsDir[4]}`];
  }
  const m = /^(.+?)\.(test|spec)(\.[cm]?[jt]sx?)$/i.exec(posix);
  if (m) {
    return [`${m[1]}${m[3]}`];
  }
  const ext = /^(.+?)(\.[cm]?[jt]sx?)$/i.exec(posix);
  if (ext) {
    const slash = ext[1].lastIndexOf('/');
    const dir = slash >= 0 ? ext[1].slice(0, slash + 1) : '';
    const base = slash >= 0 ? ext[1].slice(slash + 1) : ext[1];
    return [
      `${ext[1]}.test${ext[2]}`,
      `${ext[1]}.spec${ext[2]}`,
      `${dir}__tests__/${base}.test${ext[2]}`,
      `${dir}__tests__/${base}.spec${ext[2]}`,
    ];
  }
  return [];
}

export interface TestOutcome {
  label: string;
  outcome: 'passed' | 'failed' | 'skipped';
  message?: string;
}

/** Parses TAP (`node --test`) output into per-test outcomes. */
export function parseTapOutput(stdout: string): TestOutcome[] {
  const out: TestOutcome[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(ok|not ok)\s+\d+\s+-\s+(.+?)(?:\s+#\s*(SKIP|TODO).*)?$/.exec(line);
    if (!m) continue;
    const ok = m[1] === 'ok';
    const label = m[2].trim();
    const directive = m[3];
    out.push({
      label,
      outcome: directive ? 'skipped' : ok ? 'passed' : 'failed',
    });
  }
  return out;
}

/** Parses Vitest (`--reporter=json`) or Jest (`--json`) output into per-test outcomes. */
export function parseVitestJestJson(stdout: string): TestOutcome[] {
  const start = stdout.indexOf('{');
  if (start === -1) return [];
  try {
    const raw = JSON.parse(stdout.slice(start)) as {
      testResults?: {
        assertionResults?: {
          title?: string;
          status?: string;
          failureMessages?: string[];
        }[];
      }[];
    };
    const out: TestOutcome[] = [];
    for (const suite of raw.testResults ?? []) {
      for (const a of suite.assertionResults ?? []) {
        if (!a.title) continue;
        const outcome: TestOutcome['outcome'] =
          a.status === 'passed' ? 'passed' : a.status === 'pending' || a.status === 'skipped' || a.status === 'todo' ? 'skipped' : 'failed';
        out.push({
          label: a.title,
          outcome,
          message: a.failureMessages?.join('\n') || undefined,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Generates a starter `node:test` file when Go to Test offers to create one. */
export function starterTestSource(importSpec: string, baseName: string): string {
  return [
    `import { describe, it } from 'node:test';`,
    `import assert from 'node:assert';`,
    `// import {} from '${importSpec}';`,
    ``,
    `describe('${baseName}', () => {`,
    `  it('works', () => {`,
    `    assert.strictEqual(1 + 1, 2);`,
    `  });`,
    `});`,
    ``,
  ].join('\n');
}
