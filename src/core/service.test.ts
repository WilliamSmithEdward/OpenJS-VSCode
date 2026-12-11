import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Index } from './index';
import { parseJsDoc } from './jsdoc';
import { openDoc, Service } from './service';

function makeService() {
  const index = new Index();
  const esStub = readFileSync(join(__dirname, '..', '..', 'stubs', 'es.d.ts'), 'utf8');
  index.set(openDoc('file:///stubs/es.d.ts', esStub, 'es.d.ts', '').info);
  return { index, service: new Service(index) };
}

describe('core Service', () => {
  it('resolves cross-file imports, hover Quick Info, member completions, and signature help', () => {
    const { index, service } = makeService();
    const models = openDoc(
      'file:///ws/src/models.ts',
      `/** Domain user */\nexport interface User { name: string; }\n/** Greets user\n * @param u - target user\n */\nexport function greet(u: User): string { return u.name; }`,
      'src/models.ts',
      'src/models',
    );
    const app = openDoc(
      'file:///ws/src/app.ts',
      `import { greet, type User } from './models';\nconst u: User = { name: 'Ada' };\nconst msg = greet(u);\nmsg.\n`,
      'src/app.ts',
      'src/app',
    );
    index.set(models.info);
    index.set(app.info);

    const greetOffset = app.src.indexOf('greet(u)');
    const hover = service.hover(app, greetOffset + 1);
    expect(hover?.signature).toContain('function greet(u: User): string');
    expect(hover?.summary).toContain('Greets user');

    const sig = service.signatureHelp(app, greetOffset + 'greet('.length);
    expect(sig?.label).toContain('greet');
    expect(sig?.params[0].doc).toContain('target user');

    const dotOffset = app.src.indexOf('msg.') + 4;
    const comps = service.complete(app, dotOffset);
    expect(comps.some((c) => c.label === 'toUpperCase')).toBe(true);
    expect(comps.some((c) => c.label === 'trim')).toBe(true);
  });

  it('supports control-flow narrowing and inlay hints', () => {
    const { index, service } = makeService();
    const doc = openDoc(
      'file:///ws/src/narrow.ts',
      `function f(x: string | number) {\n  if (typeof x === 'string') {\n    x.\n  }\n}\nconst n = 42;\nf('hi');\n`,
      'src/narrow.ts',
      'src/narrow',
    );
    index.set(doc.info);

    const dotOffset = doc.src.indexOf('x.') + 2;
    const comps = service.complete(doc, dotOffset);
    expect(comps.some((c) => c.label === 'startsWith')).toBe(true);

    const hints = service.inlayHints(doc, { parameterNames: 'literals', variableTypes: true, returnTypes: false });
    expect(hints.some((h) => h.label === 'x:')).toBe(true);
    expect(hints.some((h) => h.label === ': number')).toBe(true);
  });

  it('parses JSDoc tags containing nested object-type braces cleanly', () => {
    const notes = parseJsDoc(`/**
     * Connects to a server.
     * @param {{ host: string, port: number }} opts - Connection options
     * @returns {{ ok: boolean, info: { id: number } }} Result object
     * @type {{ [key: string]: number }}
     */`);
    expect(notes?.paramTypes.opts).toBe('{ host: string, port: number }');
    expect(notes?.params.opts).toBe('Connection options');
    expect(notes?.returnType).toBe('{ ok: boolean, info: { id: number } }');
    expect(notes?.returns).toBe('Result object');
    expect(notes?.type).toBe('{ [key: string]: number }');
  });
});
