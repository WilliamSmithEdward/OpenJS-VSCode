/**
 * Stimulus (`@hotwired/stimulus`) controller identifier derivation and template
 * attribute scanner (`data-controller`, `data-action`, `data-*-target`).
 *
 * Pure core module (zero `vscode` imports). Linear in input length.
 */

export interface StimulusRef {
  kind: 'controller' | 'action' | 'target';
  controller: string;
  method?: string;
  target?: string;
  start: number;
  end: number;
}

const CONTROLLER_FILE_RE = /(?:^|\/)([^/]+)[_-]controller\.[cm]?[jt]sx?$/i;
const CONTROLLERS_DIR_RE = /(?:^|\/)controllers\/(.+)[_-]controller\.[cm]?[jt]sx?$/i;

/**
 * Derives the Stimulus controller identifier from a workspace-relative path.
 *
 * Examples:
 * - `app/javascript/controllers/hello_controller.js` -> `hello`
 * - `resources/js/controllers/user_profile_controller.ts` -> `user-profile`
 * - `src/controllers/admin/modal_controller.js` -> `admin--modal`
 * - `hello-controller.ts` -> `hello`
 */
export function stimulusIdentifier(relPath: string): string | undefined {
  const norm = relPath.replace(/\\/g, '/');
  const nested = CONTROLLERS_DIR_RE.exec(norm);
  if (nested) {
    return nested[1]
      .split('/')
      .map((seg) => seg.replace(/_/g, '-'))
      .join('--')
      .toLowerCase();
  }
  const flat = CONTROLLER_FILE_RE.exec(norm);
  if (flat) {
    return flat[1].replace(/_/g, '-').toLowerCase();
  }
  return undefined;
}

const DATA_CONTROLLER_RE = /\bdata-controller\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const DATA_ACTION_RE = /\bdata-action\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const DATA_TARGET_RE = /\bdata-([a-z0-9][a-z0-9_-]*)-target\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/**
 * Scans an HTML / Blade / ERB / Twig / JSX / Vue / Svelte template for
 * Stimulus `data-controller` and `data-action` references with exact byte
 * offsets.
 */
export function scanStimulusTemplate(src: string): StimulusRef[] {
  const refs: StimulusRef[] = [];

  DATA_CONTROLLER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DATA_CONTROLLER_RE.exec(src)) !== null) {
    const val = m[1] ?? m[2] ?? '';
    const valStart = m.index + m[0].length - 1 - val.length;
    let pos = 0;
    while (pos < val.length) {
      while (pos < val.length && /\s/.test(val[pos])) pos++;
      const tokStart = pos;
      while (pos < val.length && !/\s/.test(val[pos])) pos++;
      if (pos > tokStart) {
        const controller = val.slice(tokStart, pos).toLowerCase();
        if (/^[a-z0-9][a-z0-9_-]*$/.test(controller)) {
          refs.push({
            kind: 'controller',
            controller,
            start: valStart + tokStart,
            end: valStart + pos,
          });
        }
      }
    }
  }

  DATA_ACTION_RE.lastIndex = 0;
  while ((m = DATA_ACTION_RE.exec(src)) !== null) {
    const val = m[1] ?? m[2] ?? '';
    const valStart = m.index + m[0].length - 1 - val.length;
    let pos = 0;
    while (pos < val.length) {
      while (pos < val.length && /\s/.test(val[pos])) pos++;
      const tokStart = pos;
      while (pos < val.length && !/\s/.test(val[pos])) pos++;
      if (pos > tokStart) {
        // Descriptor syntax: `[event->]controller#method[:options]`
        const desc = val.slice(tokStart, pos);
        const arrow = desc.indexOf('->');
        const targetPart = arrow >= 0 ? desc.slice(arrow + 2) : desc;
        const hash = targetPart.indexOf('#');
        if (hash > 0) {
          const controller = targetPart.slice(0, hash).toLowerCase();
          const rest = targetPart.slice(hash + 1);
          const colon = rest.indexOf(':');
          const method = colon >= 0 ? rest.slice(0, colon) : rest;
          if (/^[a-z0-9][a-z0-9_-]*$/.test(controller) && /^[A-Za-z_$][\w$]*$/.test(method)) {
            const methodOffsetInDesc = (arrow >= 0 ? arrow + 2 : 0) + hash + 1;
            refs.push({
              kind: 'action',
              controller,
              method,
              start: valStart + tokStart + methodOffsetInDesc,
              end: valStart + tokStart + methodOffsetInDesc + method.length,
            });
          }
        }
      }
    }
  }

  DATA_TARGET_RE.lastIndex = 0;
  while ((m = DATA_TARGET_RE.exec(src)) !== null) {
    const controller = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? '';
    const valStart = m.index + m[0].length - 1 - val.length;
    let pos = 0;
    while (pos < val.length) {
      while (pos < val.length && /\s/.test(val[pos])) pos++;
      const tokStart = pos;
      while (pos < val.length && !/\s/.test(val[pos])) pos++;
      if (pos > tokStart) {
        const target = val.slice(tokStart, pos);
        if (/^[A-Za-z_$][\w$]*$/.test(target)) {
          refs.push({
            kind: 'target',
            controller,
            target,
            start: valStart + tokStart,
            end: valStart + pos,
          });
        }
      }
    }
  }

  return refs;
}
