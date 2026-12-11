import { describe, expect, it } from 'vitest';
import { codeActions, organizeImports } from './actions';
import { check } from './checks';
import { compileErrors } from './compile';
import { format } from './format';
import { Index } from './index';
import { moveImportEdits } from './move';
import { pasteImportEdits } from './paste';
import { openDoc, Service } from './service';
import { versionErrors } from './versions';

describe('Phase 2: diagnostics, actions, format, paste, move, frameworks', () => {
  it('detects compile-time and ES target version errors', () => {
    const bad = openDoc('file:///a.ts', 'return 1; const x;', 'a.ts', 'a');
    const cErrs = compileErrors(bad.program);
    expect(cErrs.some((e) => e.message.includes('return'))).toBe(true);
    expect(cErrs.some((e) => e.message.includes('const'))).toBe(true);

    const badAwait = openDoc(
      'file:///await.ts',
      `function f(a = await get()) { switch (await x) { case await y: break; } for await (const item of list) {} }`,
      'await.ts',
      'await',
    );
    const awaitErrs = compileErrors(badAwait.program);
    expect(awaitErrs.filter((e) => e.message.includes('await')).length).toBe(4);

    const modern = openDoc('file:///b.ts', 'const a = obj?.x ?? 1;', 'b.ts', 'b');
    const vErrs = versionErrors(modern.program, 'ES2019');
    expect(vErrs.length).toBeGreaterThanOrEqual(2);
    expect(versionErrors(modern.program, 'ES2022')).toEqual([]);
  });

  it('reports conservative checks and respects openjs-ignore', () => {
    const index = new Index();
    const service = new Service(index);
    const doc = openDoc(
      'file:///c.ts',
      `import { unused } from './x';\nfunction f(a: number) {\n  const dead = 1;\n  const obj = { k: 1, k: 2 };\n  if (a === a) return obj;\n  return 0;\n}\nf();\n`,
      'c.ts',
      'c',
    );
    index.set(doc.info);
    const probs = check(doc, service);
    const codes = new Set(probs.map((p) => p.code));
    expect(codes.has('unused-import')).toBe(true);
    expect(codes.has('unused-variable')).toBe(true);
    expect(codes.has('duplicate-key')).toBe(true);
    expect(codes.has('self-compare')).toBe(true);
    expect(codes.has('too-few-arguments')).toBe(true);

    const ignored = openDoc('file:///d.ts', `// openjs-ignore-next-line self-compare\nif (a === a) {}\n`, 'd.ts', 'd');
    expect(check(ignored, service).some((p) => p.code === 'self-compare')).toBe(false);
  });

  it('organizes imports, formats with token verification, and computes paste/move edits', () => {
    const index = new Index();
    const service = new Service(index);
    const src = `import { b } from './b';\nimport fs from 'node:fs';\nexport const x = fs;\n`;
    const doc = openDoc('file:///src/a.ts', src, 'src/a.ts', 'src/a');
    index.set(doc.info);
    const probs = check(doc, service);
    const org = organizeImports(doc, new Set(['b']));
    expect(org.length).toBe(1);
    expect(org[0].text).toBe(`import fs from 'node:fs';\n`);

    const acts = codeActions(doc, { start: 0, end: 20 }, probs, service);
    expect(acts.some((a) => a.title === 'Remove unused imports')).toBe(true);

    const messy = `function f() {\nconst x = 1;\n  return x;\n}`;
    const formatted = format(messy, { tabSize: 2, insertSpaces: true });
    expect(formatted).toBe(`function f() {\n  const x = 1;\n  return x;\n}\n`);

    const toDoc = openDoc('file:///src/sub/c.ts', 'const y = 1;\n', 'src/sub/c.ts', 'src/sub/c');
    const pasted = pasteImportEdits(doc, 'console.log(x);', toDoc, service);
    expect(pasted.length).toBe(1);
    expect(pasted[0].text).toContain("import { x } from '../a'");

    const moved = moveImportEdits(doc, 'src/b.ts', 'src/lib/b.ts');
    expect(moved.length).toBe(1);
    expect(moved[0].text).toBe("'./lib/b'");
  });

  it('extracts Express/Hono route keys and process.env keys', () => {
    const doc = openDoc('file:///srv.ts', `app.get('/api/health', () => process.env.PORT);`, 'srv.ts', 'srv');
    expect(doc.info.keys.some((k) => k.kind === 'route' && k.name === '/api/health')).toBe(true);
    expect(doc.info.keys.some((k) => k.kind === 'env' && k.name === 'PORT')).toBe(true);
  });
});
