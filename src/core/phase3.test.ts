import { describe, expect, it } from 'vitest';
import { formatRemoteValue, parseInspectorUrl } from './cdp';
import { check } from './checks';
import { isGitIgnored, matchesAny, parseGitIgnore, tsExcludeToRegExps } from './glob';
import { Index } from './index';
import { formatMicros, parseCpuProfile } from './profile';
import { openDoc, Service } from './service';
import { companionPaths, discoverTests, isTestFilePath } from './testrunner';
import { parseEslintJson, parseOxlintJson, parseTscOutput } from './tools';
import { parseTsConfig } from './tsconfig';

describe('Phase 3: CDP, profiler, testrunner, and external tools', () => {
  it('parses V8 inspector URLs and formats remote values', () => {
    expect(parseInspectorUrl('Debugger listening on ws://127.0.0.1:9229/abc-123\n')).toBe('ws://127.0.0.1:9229/abc-123');
    expect(formatRemoteValue({ type: 'string', value: 'hello' })).toBe('"hello"');
    expect(formatRemoteValue({ type: 'number', value: 42 })).toBe('42');
    expect(formatRemoteValue(undefined)).toBe('undefined');
  });

  it('parses V8 .cpuprofile JSON and formats durations', () => {
    const sample = JSON.stringify({
      startTime: 0,
      endTime: 10000,
      nodes: [
        { id: 1, callFrame: { functionName: '(root)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, children: [2] },
        { id: 2, callFrame: { functionName: 'hotFn', scriptId: '1', url: 'file:///app/index.js', lineNumber: 9, columnNumber: 0 }, children: [3] },
        { id: 3, callFrame: { functionName: 'leafFn', scriptId: '1', url: 'file:///app/index.js', lineNumber: 19, columnNumber: 0 } },
      ],
      samples: [2, 3, 3],
      timeDeltas: [2000, 3000, 5000],
    });
    const parsed = parseCpuProfile(sample);
    expect(parsed).toBeDefined();
    expect(parsed!.entries[0].name).toBe('leafFn');
    expect(parsed!.entries[0].selfUs).toBe(8000);
    expect(parsed!.entries[1].name).toBe('hotFn');
    expect(parsed!.entries[1].inclusiveUs).toBe(10000);
    expect(formatMicros(8000)).toBe('8.0 ms');
  });

  it('discovers nested describe/it/test suites and pairs test files', () => {
    const doc = openDoc(
      'file:///src/math.test.ts',
      `describe('math', () => {\n  it('adds', () => {});\n  test('subtracts', () => {});\n});\n`,
      'src/math.test.ts',
      'src/math.test',
    );
    const found = discoverTests(doc.program);
    expect(found.length).toBe(3);
    expect(found[1].parentId).toBe('math');
    expect(isTestFilePath('src/math.test.ts')).toBe(true);
    expect(companionPaths('src/math.ts')).toEqual([
      'src/math.test.ts',
      'src/math.spec.ts',
      'src/__tests__/math.test.ts',
      'src/__tests__/math.spec.ts',
    ]);
    expect(companionPaths('src/math.test.ts')).toEqual(['src/math.ts']);
  });

  it('parses ESLint, Oxlint, and tsc output cleanly', () => {
    const eslint = parseEslintJson(JSON.stringify([{ filePath: '/app/a.ts', messages: [{ line: 3, column: 5, message: 'No var', ruleId: 'no-var', severity: 2 }] }]));
    expect(eslint[0]).toMatchObject({ file: '/app/a.ts', line: 2, column: 4, code: 'no-var', severity: 'error' });

    const oxlint = parseOxlintJson(JSON.stringify({ diagnostics: [{ filename: 'a.ts', message: 'Unused', code: 'no-unused-vars', severity: 'warning', labels: [{ span: { line: 2, column: 1 } }] }] }));
    expect(oxlint[0]).toMatchObject({ file: 'a.ts', line: 1, column: 0, code: 'no-unused-vars', severity: 'warning' });

    const tsc = parseTscOutput(`src/a.ts(10,3): error TS2322: Type 'string' is not assignable to type 'number'.\n`);
    expect(tsc[0]).toMatchObject({ file: 'src/a.ts', line: 9, column: 2, code: 'TS2322', severity: 'error' });
  });

  it('ignores TypeScript this-parameters in arity checks and detects mixed-quote duplicate switch cases', () => {
    const index = new Index();
    const src = [
      `function onClick(this: { id: number }, ev: string) { return ev; }`,
      `onClick('tap');`,
      `function pick(v: string) {`,
      `  switch (v) {`,
      `    case 'a': return 1;`,
      `    case "a": return 2;`,
      `  }`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/checks-edge.ts', src, 'src/checks-edge.ts', 'src/checks-edge');
    index.set(doc.info);
    const problems = check(doc, new Service(index));
    expect(problems.some((p) => p.code === 'too-few-arguments' || p.code === 'too-many-arguments')).toBe(false);
    expect(problems.some((p) => p.code === 'duplicate-case')).toBe(true);
  });

  it('respects tsconfig.json exclude/outDir and .gitignore rules including negations', () => {
    const cfg = parseTsConfig(`{
      // comment
      "compilerOptions": { "target": "ES2022", "outDir": "./dist" },
      "exclude": ["public/assets", "**/*.min.js"]
    }`);
    expect(cfg.outDir).toBe('./dist');
    expect(cfg.exclude).toEqual(['public/assets', '**/*.min.js']);

    const tsEx = tsExcludeToRegExps(cfg.exclude ?? [], cfg.outDir);
    expect(matchesAny('public/assets/app.js', tsEx)).toBe(true);
    expect(matchesAny('public/assets/chunks/vendor.mjs', tsEx)).toBe(true);
    expect(matchesAny('dist/index.js', tsEx)).toBe(true);
    expect(matchesAny('src/bundle.min.js', tsEx)).toBe(true);
    expect(matchesAny('public/assets2/app.js', tsEx)).toBe(false);
    expect(matchesAny('src/app.ts', tsEx)).toBe(false);

    const gi = parseGitIgnore([
      '# Build output',
      '/public/assets/',
      '!public/assets/keep.js',
      '*.generated.ts',
      'coverage',
    ].join('\n'));
    expect(isGitIgnored('public/assets/bundle.js', gi)).toBe(true);
    expect(isGitIgnored('public/assets/sub/chunk.js', gi)).toBe(true);
    expect(isGitIgnored('public/assets/keep.js', gi)).toBe(false);
    expect(isGitIgnored('src/api.generated.ts', gi)).toBe(true);
    expect(isGitIgnored('packages/web/coverage/lcov.js', gi)).toBe(true);
    expect(isGitIgnored('src/index.ts', gi)).toBe(false);
  });
});
