import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lex } from './lexer';
import { parse } from './parser';

describe('lexer & parser', () => {
  it('parses fixtures/workspace/src/syntax_zoo.ts with zero errors', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'fixtures', 'workspace', 'src', 'syntax_zoo.ts'), 'utf8');
    const res = parse(src, { ts: true, jsx: false });
    expect(res.errors).toEqual([]);
  });
  it('lexes template literals with nested interpolations and regex vs division', () => {
    const { tokens } = lex('const a = `hi ${`inner ${1 + 2}`}!`; const b = 10 / 2; const r = /foo\\/bar/gi;');
    expect(tokens.some((t) => t.kind === 'templateHead')).toBe(true);
    expect(tokens.some((t) => t.kind === 'regex' && t.text === '/foo\\/bar/gi')).toBe(true);
    expect(tokens.some((t) => t.kind === 'punct' && t.text === '/')).toBe(true);
  });

  it('parses modern TypeScript classes, interfaces, enums, generics, and satisfies cleanly', () => {
    const src = `
      export interface Box<T> {
        readonly value: T;
        map<U>(fn: (v: T) => U): Box<U>;
      }
      export enum Color { Red = 'red', Blue = 'blue' }
      export class Impl<T> implements Box<T> {
        #hidden = 1;
        constructor(public readonly value: T) {}
        map<U>(fn: (v: T) => U): Box<U> {
          return new Impl(fn(this.value));
        }
      }
      const x = { a: 1 } satisfies Record<string, number>;
    `;
    const res = parse(src, { ts: true, jsx: false });
    expect(res.errors).toEqual([]);
    expect(res.program.body.length).toBe(4);
  });

  it('parses TSX components with props and fragments cleanly', () => {
    const src = `
      export function Card({ title }: { title: string }) {
        return (
          <>
            <div className="card" data-id={42}>
              <h1>{title}</h1>
            </div>
          </>
        );
      }
    `;
    const res = parse(src, { ts: true, jsx: true });
    expect(res.errors).toEqual([]);
  });

  it('recovers from syntax errors without hanging', () => {
    const res = parse('function broken( { const x = ; } export const ok = 1;', { ts: true });
    expect(res.errors.length).toBeGreaterThan(0);
  });

  it('handles corpus edge cases: async function exprs, typeof import().prop, hyphenated JSX, generic arrows with object constraints', () => {
    const tsSrc = `
      declare global { interface String { trimChar(c: string): string; } }
      type Parse = typeof import('es-module-lexer').parse;
      const fn = async function (req: unknown, reply: unknown) { return [req, reply]; };
      export const compose = <E extends { Bindings: Record<string, string> } = { Bindings: {} }>(x: E) => x;
    `;
    expect(parse(tsSrc, { ts: true, jsx: false }).errors).toEqual([]);

    const tsxSrc = `export const El = () => <my-element aria-label="hi" data-testid="1" />;`;
    expect(parse(tsxSrc, { ts: true, jsx: true }).errors).toEqual([]);
  });

  it('handles Wave 3 corpus syntax: import types, typeof<T>, instantiation expressions, async? fields, adjacent JSX closing tags', () => {
    const tsSrc = `
      type Model = import('./types').PrinterModel<string>;
      type Ret = ReturnType<typeof fn<number>>;
      const TabList = ListView<string>;
      const ref = inject(ElementRef<HTMLElement>);
      class Wrapper { public readonly async?: boolean; }
    `;
    expect(parse(tsSrc, { ts: true, jsx: false }).errors).toEqual([]);

    const tsxSrc = `
      export const Links = () => (
        <div><a href="/a">Sign in</a> or <a href="/b">sign up</a>.</div>
      );
    `;
    expect(parse(tsxSrc, { ts: true, jsx: true }).errors).toEqual([]);

    const destructSrc = `({ position: pos, options: { stack, stackWeight = 1 } } = box);`;
    expect(parse(destructSrc, { ts: true, jsx: false }).errors).toEqual([]);
  });
});
