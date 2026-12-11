/**
 * Compile-time structural checks for JavaScript & TypeScript on syntactically
 * valid trees (mirrors V8/TypeScript early errors without guessing).
 */
import { eachChild, type Node, type Program, type Span } from './ast';

export interface CompileError extends Span {
  message: string;
}

export function compileErrors(program: Program): CompileError[] {
  const errors: CompileError[] = [];

  const visit = (node: Node, inFn: boolean, inLoop: boolean, inSwitch: boolean, inAsync: boolean): void => {
    switch (node.kind) {
      case 'Return':
        if (!inFn) {
          errors.push({ message: 'Illegal return statement outside of a function', start: node.start, end: node.end });
        }
        break;
      case 'Break':
        if (!inLoop && !inSwitch && !node.label) {
          errors.push({ message: 'Illegal break statement', start: node.start, end: node.end });
        }
        break;
      case 'Continue':
        if (!inLoop && !node.label) {
          errors.push({ message: 'Illegal continue statement', start: node.start, end: node.end });
        }
        break;
      case 'Await':
        if (inFn && !inAsync) {
          errors.push({ message: "'await' is only valid in async functions and top-level modules", start: node.start, end: node.start + 5 });
        }
        break;
      case 'Switch': {
        visit(node.discriminant, inFn, inLoop, inSwitch, inAsync);
        let defaultCount = 0;
        for (const c of node.cases) {
          if (!c.test) {
            defaultCount++;
            if (defaultCount > 1) {
              errors.push({ message: "More than one 'default' clause in switch statement", start: c.start, end: c.start + 7 });
            }
          } else {
            visit(c.test, inFn, inLoop, inSwitch, inAsync);
          }
        }
        for (const c of node.cases) {
          for (const s of c.consequent) visit(s, inFn, inLoop, true, inAsync);
        }
        return;
      }
      case 'VarDecl': {
        if (node.declKind === 'const' && !node.declare) {
          for (const d of node.decls) {
            if (!d.init) {
              errors.push({ message: "Missing initializer in 'const' declaration", start: d.start, end: d.end });
            }
          }
        }
        break;
      }
      case 'FunctionDecl':
      case 'FunctionExpr':
      case 'ArrowFunction':
      case 'MethodDef': {
        const nextAsync = Boolean(node.async);
        for (const p of node.params) {
          if (p.default) visit(p.default, true, false, false, nextAsync);
        }
        if ('body' in node && node.body) {
          visit(node.body, true, false, false, nextAsync);
        }
        return;
      }
      case 'For':
      case 'While':
      case 'DoWhile':
        eachChild(node, (c) => visit(c, inFn, true, inSwitch, inAsync));
        return;
      case 'ForIn':
      case 'ForOf':
        if (node.kind === 'ForOf' && node.await && inFn && !inAsync) {
          errors.push({ message: "'for await' is only valid in async functions and top-level modules", start: node.start, end: node.start + 9 });
        }
        // `for (const x of arr)` has no initializer on the `const`, which is valid!
        visit(node.right, inFn, inLoop, inSwitch, inAsync);
        visit(node.body, inFn, true, inSwitch, inAsync);
        return;
    }
    eachChild(node, (c) => visit(c, inFn, inLoop, inSwitch, inAsync));
  };

  for (const stmt of program.body) {
    visit(stmt, false, false, false, true);
  }
  return errors;
}
