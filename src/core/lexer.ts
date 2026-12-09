/**
 * Zero-dependency ES2025 + TypeScript + JSX/TSX tokenizer.
 *
 * Produces flat `Token[]` (with `lineBreakBefore` for ASI and formatting) and
 * `Comment[]` (for JSDoc attachment, folding, and TODO highlighting). Handles
 * nested template literal `${...}` interpolations and regex-vs-division
 * disambiguation in a single linear pass.
 */

export type TokenKind =
  | 'ident'
  | 'privateIdent'
  | 'keyword'
  | 'number'
  | 'bigint'
  | 'string'
  | 'templateNoSub'
  | 'templateHead'
  | 'templateMiddle'
  | 'templateTail'
  | 'regex'
  | 'punct'
  | 'eof';

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
  lineBreakBefore: boolean;
}

export interface Comment {
  kind: 'line' | 'block' | 'jsdoc';
  text: string;
  start: number;
  end: number;
}

export interface LexResult {
  tokens: Token[];
  comments: Comment[];
}

export const KEYWORDS = new Set<string>([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
  'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let',
  'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try',
  'typeof', 'var', 'void', 'while', 'with', 'yield',
]);

export const TS_CONTEXTUAL_KEYWORDS = new Set<string>([
  'abstract', 'accessor', 'any', 'as', 'asserts', 'async', 'bigint', 'boolean',
  'declare', 'from', 'get', 'implements', 'infer', 'interface', 'is', 'keyof',
  'module', 'namespace', 'never', 'number', 'object', 'of', 'out', 'override',
  'private', 'protected', 'public', 'readonly', 'require', 'satisfies', 'set',
  'static', 'string', 'symbol', 'type', 'undefined', 'unique', 'unknown', 'using',
]);

const REGEX_PREV_KEYWORDS = new Set<string>([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await',
  'in', 'instanceof', 'new', 'of', 'else', 'do',
]);

const REGEX_PREV_PUNCTS = new Set<string>([
  '(', '[', '{', ',', ';', ':', '?', '=', '+=', '-=', '*=', '/=', '%=', '**=',
  '<<=', '>>=', '>>>=', '&=', '^=', '|=', '&&=', '||=', '??=', '=>', '&&', '||',
  '??', '|', '^', '&', '==', '!=', '===', '!==', '<', '<=', '>', '>=', '<<',
  '>>', '>>>', '+', '-', '*', '/', '%', '**', '!', '~', '...',
]);

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 95 // _
    || code === 36 // $
    || code >= 128;
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isHex(code: number): boolean {
  return isDigit(code) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

function canStartRegex(prev: Token | undefined): boolean {
  if (!prev) {
    return true;
  }
  if (prev.kind === 'templateHead' || prev.kind === 'templateMiddle') {
    return true;
  }
  if (prev.kind === 'keyword') {
    return REGEX_PREV_KEYWORDS.has(prev.text);
  }
  if (prev.kind === 'punct') {
    return REGEX_PREV_PUNCTS.has(prev.text);
  }
  return false;
}

export function lex(src: string): LexResult {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  const len = src.length;
  let i = 0;
  let lineBreakBefore = false;

  // Stack of brace depths for active `${...}` inside template literals.
  const templateBraceStack: number[] = [];
  let braceDepth = 0;

  // Optional shebang at start of file.
  if (len >= 2 && src.charCodeAt(0) === 35 && src.charCodeAt(1) === 33) {
    const start = 0;
    i = 2;
    while (i < len && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) {
      i++;
    }
    comments.push({ kind: 'line', text: src.slice(start, i), start, end: i });
  }

  const scanTemplateChunk = (start: number, isHead: boolean): void => {
    while (i < len) {
      const ch = src.charCodeAt(i);
      if (ch === 92) { // backslash escape
        i += 2;
        continue;
      }
      if (ch === 96) { // closing `
        i++;
        tokens.push({
          kind: isHead ? 'templateNoSub' : 'templateTail',
          text: src.slice(start, i),
          start,
          end: i,
          lineBreakBefore,
        });
        lineBreakBefore = false;
        return;
      }
      if (ch === 36 && i + 1 < len && src.charCodeAt(i + 1) === 123) { // ${
        i += 2;
        templateBraceStack.push(braceDepth);
        braceDepth++;
        tokens.push({
          kind: isHead ? 'templateHead' : 'templateMiddle',
          text: src.slice(start, i),
          start,
          end: i,
          lineBreakBefore,
        });
        lineBreakBefore = false;
        return;
      }
      i++;
    }
    // Unterminated template literal.
    tokens.push({
      kind: isHead ? 'templateNoSub' : 'templateTail',
      text: src.slice(start, i),
      start,
      end: i,
      lineBreakBefore,
    });
    lineBreakBefore = false;
  };

  while (i < len) {
    const ch = src.charCodeAt(i);

    // Whitespace
    if (ch === 32 || ch === 9 || ch === 11 || ch === 12 || ch === 0xfeff) {
      i++;
      continue;
    }
    if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) {
      if (ch === 13 && i + 1 < len && src.charCodeAt(i + 1) === 10) {
        i += 2;
      } else {
        i++;
      }
      lineBreakBefore = true;
      continue;
    }

    // Comments or regex or `/`
    if (ch === 47) { // /
      const next = i + 1 < len ? src.charCodeAt(i + 1) : 0;
      if (next === 47) { // //
        const start = i;
        i += 2;
        while (i < len && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) {
          i++;
        }
        comments.push({ kind: 'line', text: src.slice(start, i), start, end: i });
        continue;
      }
      if (next === 42) { // /*
        const start = i;
        const isJsDoc = i + 2 < len && src.charCodeAt(i + 2) === 42 && (i + 3 >= len || src.charCodeAt(i + 3) !== 47);
        i += 2;
        while (i < len) {
          const c = src.charCodeAt(i);
          if (c === 10 || c === 13) {
            lineBreakBefore = true;
          }
          if (c === 42 && i + 1 < len && src.charCodeAt(i + 1) === 47) {
            i += 2;
            break;
          }
          i++;
        }
        comments.push({ kind: isJsDoc ? 'jsdoc' : 'block', text: src.slice(start, i), start, end: i });
        continue;
      }
      // Regex literal? Never treat `</` (JSX closing tag) as `<` followed by a regex.
      const prevTok = tokens[tokens.length - 1];
      if (
        canStartRegex(prevTok)
        && !(prevTok && prevTok.kind === 'punct' && prevTok.text === '<' && prevTok.end === i)
      ) {
        const start = i;
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len) {
          const c = src.charCodeAt(j);
          if (c === 10 || c === 13) {
            break;
          }
          if (c === 92) {
            j += 2;
            continue;
          }
          if (c === 91) {
            inClass = true;
          } else if (c === 93) {
            inClass = false;
          } else if (c === 47 && !inClass) {
            j++;
            while (j < len && isIdentPart(src.charCodeAt(j))) {
              j++;
            }
            closed = true;
            break;
          }
          j++;
        }
        if (closed) {
          tokens.push({ kind: 'regex', text: src.slice(start, j), start, end: j, lineBreakBefore });
          lineBreakBefore = false;
          i = j;
          continue;
        }
      }
    }

    // Closing brace that resumes a template literal
    if (ch === 125 && templateBraceStack.length > 0 && braceDepth - 1 === templateBraceStack[templateBraceStack.length - 1]) {
      templateBraceStack.pop();
      braceDepth--;
      const start = i;
      i++;
      scanTemplateChunk(start, false);
      continue;
    }

    // Template literal start
    if (ch === 96) {
      const start = i;
      i++;
      scanTemplateChunk(start, true);
      continue;
    }

    // String literals (' or ")
    if (ch === 39 || ch === 34) {
      const quote = ch;
      const start = i;
      i++;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === 10 || c === 13) {
          break;
        }
        i++;
      }
      tokens.push({ kind: 'string', text: src.slice(start, i), start, end: i, lineBreakBefore });
      lineBreakBefore = false;
      continue;
    }

    // Numbers & BigInts
    if (isDigit(ch) || (ch === 46 && i + 1 < len && isDigit(src.charCodeAt(i + 1)))) {
      const start = i;
      let isBigInt = false;
      if (ch === 48 && i + 1 < len) {
        const n = src.charCodeAt(i + 1);
        if (n === 120 || n === 88) { // 0x
          i += 2;
          while (i < len && (isHex(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
        } else if (n === 98 || n === 66) { // 0b
          i += 2;
          while (i < len && (src.charCodeAt(i) === 48 || src.charCodeAt(i) === 49 || src.charCodeAt(i) === 95)) i++;
        } else if (n === 111 || n === 79) { // 0o
          i += 2;
          while (i < len && ((src.charCodeAt(i) >= 48 && src.charCodeAt(i) <= 55) || src.charCodeAt(i) === 95)) i++;
        } else {
          i++;
        }
      }
      while (i < len && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
      if (i < len && src.charCodeAt(i) === 46 && (i + 1 >= len || src.charCodeAt(i + 1) !== 46)) {
        i++;
        while (i < len && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
      }
      if (i < len && (src.charCodeAt(i) === 101 || src.charCodeAt(i) === 69)) {
        i++;
        if (i < len && (src.charCodeAt(i) === 43 || src.charCodeAt(i) === 45)) i++;
        while (i < len && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
      }
      if (i < len && src.charCodeAt(i) === 110) {
        i++;
        isBigInt = true;
      }
      tokens.push({
        kind: isBigInt ? 'bigint' : 'number',
        text: src.slice(start, i),
        start,
        end: i,
        lineBreakBefore,
      });
      lineBreakBefore = false;
      continue;
    }

    // Private identifier (#foo)
    if (ch === 35 && i + 1 < len && isIdentStart(src.charCodeAt(i + 1))) {
      const start = i;
      i += 2;
      while (i < len && isIdentPart(src.charCodeAt(i))) i++;
      tokens.push({ kind: 'privateIdent', text: src.slice(start, i), start, end: i, lineBreakBefore });
      lineBreakBefore = false;
      continue;
    }

    // Identifiers & keywords
    if (isIdentStart(ch) || (ch === 92 && i + 1 < len && src.charCodeAt(i + 1) === 117)) {
      const start = i;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (isIdentPart(c)) {
          i++;
        } else if (c === 92 && i + 1 < len && src.charCodeAt(i + 1) === 117) {
          i += 2;
          if (i < len && src.charCodeAt(i) === 123) {
            while (i < len && src.charCodeAt(i) !== 125) i++;
            if (i < len) i++;
          } else {
            i += 4;
          }
        } else {
          break;
        }
      }
      const text = src.slice(start, i);
      tokens.push({
        kind: KEYWORDS.has(text) ? 'keyword' : 'ident',
        text,
        start,
        end: i,
        lineBreakBefore,
      });
      lineBreakBefore = false;
      continue;
    }

    // Punctuators & operators (longest match up to 4 chars)
    const start = i;
    if (ch === 123) braceDepth++;
    else if (ch === 125 && braceDepth > 0) braceDepth--;

    const c2 = i + 1 < len ? src.charCodeAt(i + 1) : 0;
    const c3 = i + 2 < len ? src.charCodeAt(i + 2) : 0;
    const c4 = i + 3 < len ? src.charCodeAt(i + 3) : 0;
    let width = 1;

    if (ch === 62 && c2 === 62 && c3 === 62 && c4 === 61) { // >>>=
      width = 4;
    } else if (
      (ch === 61 && c2 === 61 && c3 === 61) || // ===
      (ch === 33 && c2 === 61 && c3 === 61) || // !==
      (ch === 62 && c2 === 62 && c3 === 62) || // >>>
      (ch === 60 && c2 === 60 && c3 === 61) || // <<=
      (ch === 62 && c2 === 62 && c3 === 61) || // >>=
      (ch === 42 && c2 === 42 && c3 === 61) || // **=
      (ch === 38 && c2 === 38 && c3 === 61) || // &&=
      (ch === 124 && c2 === 124 && c3 === 61) || // ||=
      (ch === 63 && c2 === 63 && c3 === 61) || // ??=
      (ch === 46 && c2 === 46 && c3 === 46) // ...
    ) {
      width = 3;
    } else if (
      (ch === 61 && (c2 === 61 || c2 === 62)) || // == =>
      (ch === 33 && c2 === 61) || // !=
      (ch === 60 && (c2 === 61 || c2 === 60)) || // <= <<
      (ch === 62 && (c2 === 61 || c2 === 62)) || // >= >>
      (ch === 43 && (c2 === 43 || c2 === 61)) || // ++ +=
      (ch === 45 && (c2 === 45 || c2 === 61)) || // -- -=
      (ch === 42 && (c2 === 42 || c2 === 61)) || // ** *=
      (ch === 47 && c2 === 61) || // /=
      (ch === 37 && c2 === 61) || // %=
      (ch === 38 && (c2 === 38 || c2 === 61)) || // && &=
      (ch === 124 && (c2 === 124 || c2 === 61)) || // || |=
      (ch === 94 && c2 === 61) || // ^=
      (ch === 63 && (c2 === 63 || (c2 === 46 && !isDigit(c3)))) // ?? ?.
    ) {
      width = 2;
    }

    i += width;
    tokens.push({ kind: 'punct', text: src.slice(start, i), start, end: i, lineBreakBefore });
    lineBreakBefore = false;
  }

  tokens.push({ kind: 'eof', text: '', start: len, end: len, lineBreakBefore });
  return { tokens, comments };
}
