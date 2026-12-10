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
        const m = /^(?:\{([^}]+)\}\s+)?\[?([\w.$]+)(?:=[^\]]*)?\]?(?:\s*[-–:]\s*|\s+)?(.*)$/.exec(rest);
        if (m) {
          const [, pType, pName, pDesc] = m;
          currentKey = pName;
          if (pType) paramTypes[pName] = pType.trim();
          if (pDesc) params[pName] = pDesc.trim();
        }
      } else if (currentTag === 'returns' || currentTag === 'return') {
        const m = /^(?:\{([^}]+)\}\s*)?(.*)$/.exec(rest);
        if (m) {
          if (m[1]) returnType = m[1].trim();
          if (m[2]) returns = m[2].trim();
        }
      } else if (currentTag === 'throws' || currentTag === 'exception') {
        const m = /^(?:\{([^}]+)\}\s*)?(.*)$/.exec(rest);
        if (m) {
          throws.push({ type: (m[1] ?? 'Error').trim(), text: (m[2] ?? '').trim() });
        }
      } else if (currentTag === 'deprecated') {
        deprecated = rest || true;
      } else if (currentTag === 'type') {
        const m = /^\{([^}]+)\}/.exec(rest);
        if (m) type = m[1].trim();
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
