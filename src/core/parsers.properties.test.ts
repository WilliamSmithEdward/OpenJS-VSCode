import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { codeActions } from './actions';
import { format } from './format';
import { Index } from './index';
import { lex } from './lexer';
import { parse } from './parser';
import { parseCpuProfile } from './profile';
import { openDoc, Service } from './service';
import { parseVitestJestJson } from './testrunner';

describe('Property-based fuzzing & manifest invariants', () => {
  it('never throws on arbitrary strings in lex(), parse(), or format()', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (src) => {
        const lexed = lex(src);
        expect(lexed.tokens[lexed.tokens.length - 1].kind).toBe('eof');
        const parsed = parse(src, { ts: true, jsx: false });
        expect(parsed.program.kind).toBe('Program');
        const parsedJsx = parse(src, { ts: true, jsx: true });
        expect(parsedJsx.program.kind).toBe('Program');
        const formatted = format(src);
        if (formatted !== undefined) {
          // Token stream invariant must hold whenever format() returns changes
          const a = lex(src).tokens.map((t) => `${t.kind}:${t.text}`);
          const b = lex(formatted).tokens.map((t) => `${t.kind}:${t.text}`);
          expect(b).toEqual(a);
        }
      }),
      { numRuns: Number(process.env.OPENJS_PROPERTY_RUNS) || 250 },
    );
  }, 300_000);

  it('has zero unresolved %key% placeholders in package.json against package.nls.json', () => {
    const root = join(__dirname, '..', '..');
    const pkgText = readFileSync(join(root, 'package.json'), 'utf8');
    const nls = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8')) as Record<string, string>;
    const missing: string[] = [];
    for (const m of pkgText.matchAll(/"%([^%"]+)%"/g)) {
      if (!(m[1] in nls)) missing.push(m[1]);
    }
    expect(missing).toEqual([]);
  });

  it('supports Implement Interface Members, Inline Constant, Vitest/Jest JSON, and Profile callers', () => {
    const index = new Index();
    const service = new Service(index);
    const doc = openDoc(
      'file:///src/impl.ts',
      `interface Runner { run(id: string): boolean; }\nclass Job implements Runner {}\nfunction f() {\n  const x = 1 + 2;\n  return x;\n}\n`,
      'src/impl.ts',
      'src/impl',
    );
    index.set(doc.info);

    const jobOff = doc.src.indexOf('class Job');
    const jobActs = codeActions(doc, { start: jobOff, end: jobOff }, [], service);
    expect(jobActs.some((a) => a.title.includes('Implement 1 missing interface member'))).toBe(true);

    const xOff = doc.src.indexOf('const x') + 6;
    const xActs = codeActions(doc, { start: xOff, end: xOff }, [], service);
    expect(xActs.some((a) => a.title === "Inline constant 'x'")).toBe(true);

    const vitestOut = parseVitestJestJson(JSON.stringify({
      testResults: [{ assertionResults: [{ title: 'adds', status: 'passed' }, { title: 'fails', status: 'failed', failureMessages: ['boom'] }] }],
    }));
    expect(vitestOut).toEqual([
      { label: 'adds', outcome: 'passed', message: undefined },
      { label: 'fails', outcome: 'failed', message: 'boom' },
    ]);

    const prof = parseCpuProfile(JSON.stringify({
      startTime: 0,
      endTime: 5000,
      nodes: [
        { id: 1, callFrame: { functionName: '(root)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, children: [2] },
        { id: 2, callFrame: { functionName: 'callerFn', scriptId: '1', url: 'file:///a.js', lineNumber: 0, columnNumber: 0 }, children: [3] },
        { id: 3, callFrame: { functionName: 'calleeFn', scriptId: '1', url: 'file:///a.js', lineNumber: 5, columnNumber: 0 } },
      ],
      samples: [3],
      timeDeltas: [5000],
    }));
    expect(prof?.entries[0].callers[0]?.name).toBe('callerFn');
  });
});
