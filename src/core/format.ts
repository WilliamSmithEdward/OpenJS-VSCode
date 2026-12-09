/**
 * Token-verified whitespace formatter for JavaScript & TypeScript.
 *
 * Normalizes indentation (based on brace/bracket/paren nesting), trims trailing
 * whitespace, and ensures a single trailing newline. Re-lexes the output and
 * refuses to return changes unless every token matches the original stream.
 */
import { lex } from './lexer';

export interface FormatOptions {
  tabSize: number;
  insertSpaces: boolean;
}

export function format(src: string, options: FormatOptions = { tabSize: 2, insertSpaces: true }): string | undefined {
  const indentUnit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = src.split(/\r?\n/);
  const out: string[] = [];

  let level = 0;
  let inBlockComment = false;
  let inTemplate = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (inTemplate) {
      out.push(rawLine);
      if (/(?<!\\)`/.test(rawLine)) inTemplate = false;
      continue;
    }

    if (inBlockComment) {
      out.push(trimmed ? `${indentUnit.repeat(level)} ${trimmed}` : '');
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }

    if (!trimmed) {
      out.push('');
      continue;
    }

    // Count leading closing delimiters to dedent this line
    let leadingClose = 0;
    for (let j = 0; j < trimmed.length; j++) {
      const c = trimmed[j];
      if (c === '}' || c === ']' || c === ')') leadingClose++;
      else break;
    }
    const lineLevel = Math.max(0, level - leadingClose);
    const isCase = /^(?:case\b|default\s*:)/.test(trimmed);
    const effectiveLevel = isCase && lineLevel > 0 ? lineLevel - 1 : lineLevel;
    out.push(`${indentUnit.repeat(effectiveLevel)}${trimmed}`);

    // Update nesting level using tokenized line (ignores brackets in strings/comments)
    const { tokens } = lex(trimmed);
    for (const tok of tokens) {
      if (tok.kind === 'punct') {
        if (tok.text === '{' || tok.text === '[' || tok.text === '(') level++;
        else if (tok.text === '}' || tok.text === ']' || tok.text === ')') level = Math.max(0, level - 1);
      }
    }
    // Check if a block comment or multi-line template started and didn't close on this line
    if (trimmed.includes('/*') && !trimmed.includes('*/')) inBlockComment = true;
    const backticks = (trimmed.match(/(?<!\\)`/g) ?? []).length;
    if (backticks % 2 === 1) inTemplate = true;
  }

  let formatted = out.join(eol);
  if (formatted.length > 0 && !formatted.endsWith(eol)) {
    formatted += eol;
  }
  if (formatted === src) return undefined;

  // Safety invariant: formatted output MUST lex to the exact same token sequence!
  const before = lex(src).tokens;
  const after = lex(formatted).tokens;
  if (before.length !== after.length) return undefined;
  for (let i = 0; i < before.length; i++) {
    if (before[i].kind !== after[i].kind || before[i].text !== after[i].text) {
      return undefined;
    }
  }
  return formatted;
}
