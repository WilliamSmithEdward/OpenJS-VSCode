/**
 * ECMAScript target version compatibility checks.
 *
 * Reports syntax newer than the configured `tsconfig.json` `target` or
 * `openjs.js.target` setting (e.g. `ES2019`, `ES2020`, `ES2022`).
 */
import { walk, type Program, type Span } from './ast';

export interface VersionError extends Span {
  message: string;
}

const TARGET_YEAR: Record<string, number> = {
  es5: 2009,
  es6: 2015,
  es2015: 2015,
  es2016: 2016,
  es2017: 2017,
  es2018: 2018,
  es2019: 2019,
  es2020: 2020,
  es2021: 2021,
  es2022: 2022,
  es2023: 2023,
  es2024: 2024,
  es2025: 2025,
  esnext: 9999,
};

export function parseTargetYear(target: string | undefined): number | undefined {
  if (!target) return undefined;
  return TARGET_YEAR[target.trim().toLowerCase()];
}

export function versionErrors(program: Program, target: string): VersionError[] {
  const year = parseTargetYear(target);
  if (!year || year >= 2025) return [];

  const errors: VersionError[] = [];
  walk(program, (node) => {
    if (year < 2016) {
      if (node.kind === 'Binary' && node.op === '**') {
        errors.push({ message: `Exponentiation operator (**) requires ES2016 or later (target is ${target})`, start: node.start, end: node.end });
      }
    }
    if (year < 2017) {
      if ((node.kind === 'FunctionDecl' || node.kind === 'FunctionExpr' || node.kind === 'ArrowFunction' || node.kind === 'MethodDef') && node.async) {
        errors.push({ message: `Async functions require ES2017 or later (target is ${target})`, start: node.start, end: node.start + 5 });
      }
    }
    if (year < 2018) {
      if (node.kind === 'ForOf' && node.await) {
        errors.push({ message: `Asynchronous iteration (for await...of) requires ES2018 or later (target is ${target})`, start: node.start, end: node.start + 9 });
      }
    }
    if (year < 2020) {
      if (node.kind === 'Member' && node.optional) {
        errors.push({ message: `Optional chaining (?.) requires ES2020 or later (target is ${target})`, start: node.start, end: node.end });
      } else if (node.kind === 'Logical' && node.op === '??') {
        errors.push({ message: `Nullish coalescing (??) requires ES2020 or later (target is ${target})`, start: node.start, end: node.end });
      } else if (node.kind === 'Literal' && node.type === 'bigint') {
        errors.push({ message: `BigInt literals require ES2020 or later (target is ${target})`, start: node.start, end: node.end });
      }
    }
    if (year < 2021) {
      if (node.kind === 'Assign' && (node.op === '&&=' || node.op === '||=' || node.op === '??=')) {
        errors.push({ message: `Logical assignment (${node.op}) requires ES2021 or later (target is ${target})`, start: node.start, end: node.end });
      }
    }
    if (year < 2022) {
      if (node.kind === 'StaticBlock') {
        errors.push({ message: `Class static initialization blocks require ES2022 or later (target is ${target})`, start: node.start, end: node.start + 6 });
      } else if (node.kind === 'PrivateIdent') {
        errors.push({ message: `Private identifiers (${node.name}) require ES2022 or later (target is ${target})`, start: node.start, end: node.end });
      }
    }
    if (year < 2025) {
      if (node.kind === 'VarDecl' && (node.declKind === 'using' || node.declKind === 'await using')) {
        errors.push({ message: `Explicit resource management (${node.declKind}) requires ES2025 or later (target is ${target})`, start: node.start, end: node.start + node.declKind.length });
      }
    }
  });
  return errors;
}
