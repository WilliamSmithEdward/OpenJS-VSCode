/**
 * Folding ranges, smart selection ranges, import links, and comment TODO highlights.
 */
import { pathAt, walk, type Span } from './ast';
import type { Doc } from './service';

export interface FoldRange extends Span {
  kind?: 'comment' | 'imports' | 'region';
}

export interface DocumentLinkInfo extends Span {
  specifier: string;
}

export function folds(doc: Doc): FoldRange[] {
  const out: FoldRange[] = [];

  // Multi-line block/JSDoc comments and `#region` / `// region` markers
  const regionStack: number[] = [];
  for (const c of doc.comments) {
    if (c.kind !== 'line' && c.text.includes('\n')) {
      out.push({ start: c.start, end: c.end, kind: 'comment' });
    } else if (c.kind === 'line') {
      if (/^\/\/\s*#?region\b/i.test(c.text)) {
        regionStack.push(c.start);
      } else if (/^\/\/\s*#?endregion\b/i.test(c.text) && regionStack.length > 0) {
        out.push({ start: regionStack.pop()!, end: c.end, kind: 'region' });
      }
    }
  }

  // Consecutive import blocks
  let importStart: number | undefined;
  let importEnd: number | undefined;
  let importCount = 0;
  for (const stmt of doc.program.body) {
    if (stmt.kind === 'ImportDecl') {
      if (importStart === undefined) importStart = stmt.start;
      importEnd = stmt.end;
      importCount++;
    } else {
      if (importCount > 1 && importStart !== undefined && importEnd !== undefined) {
        out.push({ start: importStart, end: importEnd, kind: 'imports' });
      }
      importStart = undefined;
      importEnd = undefined;
      importCount = 0;
    }
  }
  if (importCount > 1 && importStart !== undefined && importEnd !== undefined) {
    out.push({ start: importStart, end: importEnd, kind: 'imports' });
  }

  // Multi-line blocks, classes, interfaces, enums, switches, arrays, objects, JSX, and template literals
  walk(doc.program, (node) => {
    if (
      node.kind === 'Block' || node.kind === 'ClassDecl' || node.kind === 'ClassExpr' ||
      node.kind === 'InterfaceDecl' || node.kind === 'EnumDecl' || node.kind === 'Switch' ||
      node.kind === 'Object' || node.kind === 'Array' ||
      node.kind === 'JsxElement' || node.kind === 'JsxFragment' ||
      (node.kind === 'Literal' && node.type === 'template')
    ) {
      const nl = doc.src.indexOf('\n', node.start);
      if (nl >= 0 && nl < node.end) {
        out.push({ start: node.start, end: node.end });
      }
    }
  });

  return out;
}

export function selections(doc: Doc, offset: number): Span[] {
  const path = pathAt(doc.program, offset);
  const out: Span[] = [];
  for (let i = path.length - 1; i >= 0; i--) {
    const n = path[i];
    const prev = out[out.length - 1];
    if (!prev || prev.start !== n.start || prev.end !== n.end) {
      out.push({ start: n.start, end: n.end });
    }
  }
  return out;
}

export function importLinks(doc: Doc): DocumentLinkInfo[] {
  const out: DocumentLinkInfo[] = [];
  const seen = new Set<number>();
  const addSpec = (start: number, end: number, specifier: string): void => {
    if (!specifier || seen.has(start)) return;
    seen.add(start);
    out.push({
      start: start + 1,
      end: Math.max(start + 1, end - 1),
      specifier,
    });
  };
  for (const imp of doc.info.imports) {
    addSpec(imp.specifierStart, imp.specifierEnd, imp.specifier);
  }
  if (doc.info.moduleRefs) {
    for (const ref of doc.info.moduleRefs) {
      addSpec(ref.start, ref.end, ref.specifier);
    }
  }
  walk(doc.program, (node) => {
    if (node.kind === 'ExportDecl' && node.source?.type === 'string') {
      addSpec(node.source.start, node.source.end, node.source.raw.slice(1, -1));
    } else if (
      node.kind === 'Call' &&
      node.callee.kind === 'Ident' &&
      (node.callee.name === 'import' || node.callee.name === 'require') &&
      node.args[0]?.kind === 'Literal' &&
      node.args[0].type === 'string'
    ) {
      addSpec(node.args[0].start, node.args[0].end, node.args[0].raw.slice(1, -1));
    }
  });
  return out;
}

export function todos(doc: Doc, keywords: readonly string[]): Span[] {
  if (keywords.length === 0) return [];
  const pattern = new RegExp(`\\b(?:${keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g');
  const out: Span[] = [];
  for (const c of doc.comments) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(c.text)) !== null) {
      out.push({ start: c.start + m.index, end: c.start + m.index + m[0].length });
    }
  }
  return out;
}
