/**
 * JSDoc / TSDoc comment parser.
 *
 * Extracts summary prose, `@param`, `@returns`/`@return`, `@throws`/`@exception`,
 * `@deprecated`, `@type`, `@template`, `@typedef`, and `@see` tags for hovers,
 * signature help, and type inference in plain JavaScript files.
 */

export interface DocNotes {
  summary?: string;
  params: Record<string, string>;
  paramTypes: Record<string, string>;
  returns?: string;
  returnType?: string;
  type?: string;
  throws: { type: string; text: string }[];
  deprecated?: string | true;
  templates: string[];
  see: string[];
  examples?: string[];
}

function extractBracedType(input: string): { type?: string; rest: string } {
  if (!input.startsWith('{')) return { rest: input };
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    if (ch === 123) depth++;
    else if (ch === 125) {
      depth--;
      if (depth === 0) {
        return {
          type: input.slice(1, i).trim() || undefined,
          rest: input.slice(i + 1).trim(),
        };
      }
    }
  }
  return { rest: input };
}

export function parseJsDoc(raw: string | undefined): DocNotes | undefined {
  if (!raw) return undefined;
  let body = raw.trim();
  if (body.startsWith('/**')) body = body.slice(3);
  if (body.endsWith('*/')) body = body.slice(0, -2);

  const lines = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd());

  const summaryLines: string[] = [];
  const params: Record<string, string> = {};
  const paramTypes: Record<string, string> = {};
  const throws: { type: string; text: string }[] = [];
  const templates: string[] = [];
  const see: string[] = [];
  const examples: string[] = [];
  let returns: string | undefined;
  let returnType: string | undefined;
  let type: string | undefined;
  let deprecated: string | true | undefined;

  let inTags = false;
  let currentTag: string | undefined;
  let currentKey: string | undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    const tagMatch = /^@(\w+)(?:\s+(.*))?$/.exec(trimmed);
    if (tagMatch) {
      inTags = true;
      currentTag = tagMatch[1].toLowerCase();
      currentKey = undefined;
      const rest = (tagMatch[2] ?? '').trim();

      if (currentTag === 'param' || currentTag === 'arg' || currentTag === 'argument') {
        // `@param {Type} [name] - description` or `@param name - description`
        const { type: pType, rest: afterType } = extractBracedType(rest);
        const m = /^\[?([\w.$]+)(?:=[^\]]*)?\]?(?:\s*[-–:]\s*|\s+)?(.*)$/.exec(afterType);
        if (m) {
          const [, pName, pDesc] = m;
          currentKey = pName;
          if (pType) paramTypes[pName] = pType;
          if (pDesc) params[pName] = pDesc.trim();
        }
      } else if (currentTag === 'returns' || currentTag === 'return') {
        const { type: rType, rest: afterType } = extractBracedType(rest);
        if (rType) returnType = rType;
        if (afterType) returns = afterType;
      } else if (currentTag === 'throws' || currentTag === 'exception') {
        const { type: tType, rest: afterType } = extractBracedType(rest);
        throws.push({ type: tType ?? 'Error', text: afterType });
      } else if (currentTag === 'deprecated') {
        deprecated = rest || true;
      } else if (currentTag === 'type') {
        const { type: parsedType } = extractBracedType(rest);
        if (parsedType) type = parsedType;
      } else if (currentTag === 'template') {
        for (const name of rest.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean)) {
          templates.push(name);
        }
      } else if (currentTag === 'see') {
        if (rest) see.push(rest);
      } else if (currentTag === 'example') {
        examples.push(rest);
      }
    } else if (!inTags) {
      summaryLines.push(line);
    } else if (currentTag === 'example' && examples.length > 0) {
      const idx = examples.length - 1;
      examples[idx] = examples[idx] ? `${examples[idx]}\n${line}` : line;
    } else if (trimmed) {
      // Continuation line for the previous tag
      if ((currentTag === 'param' || currentTag === 'arg') && currentKey) {
        params[currentKey] = params[currentKey] ? `${params[currentKey]} ${trimmed}` : trimmed;
      } else if (currentTag === 'returns' || currentTag === 'return') {
        returns = returns ? `${returns} ${trimmed}` : trimmed;
      } else if (currentTag === 'deprecated') {
        deprecated = typeof deprecated === 'string' ? `${deprecated} ${trimmed}` : trimmed;
      }
    }
  }

  const summary = summaryLines.join('\n').trim() || undefined;
  const cleanedExamples = examples.map((e) => e.trim()).filter(Boolean);
  return {
    summary,
    params,
    paramTypes,
    returns,
    returnType,
    type,
    throws,
    deprecated,
    templates,
    see,
    examples: cleanedExamples.length > 0 ? cleanedExamples : undefined,
  };
}
