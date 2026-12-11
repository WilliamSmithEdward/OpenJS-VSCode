/**
 * Pure V8 Inspector / Chrome DevTools Protocol (CDP) helpers for zero-dependency
 * Node.js step debugging.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface CdpCallFrame {
  callFrameId: string;
  functionName: string;
  url: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
  scopeChain: { type: string; name?: string; object: { objectId?: string } }[];
}

export interface CdpProperty {
  name: string;
  value?: { type: string; value?: unknown; description?: string; objectId?: string; className?: string };
}

/** Extracts the `ws://127.0.0.1:<port>/<id>` inspector URL from Node stderr. */
export function parseInspectorUrl(stderr: string): string | undefined {
  const m = /Debugger listening on (ws:\/\/[^\s]+)/.exec(stderr);
  return m?.[1];
}

/** Converts a local filesystem path to a `file://` URL regex for CDP `setBreakpointByUrl`. */
export function pathToUrlRegex(fsPath: string): string {
  const url = pathToFileURL(fsPath).href;
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return escaped.replace(/^file:\/\/\/([A-Za-z]):\//, (_m, d: string) =>
    `file:///[${d.toLowerCase()}${d.toUpperCase()}]:/`);
}

/** Converts a CDP script `url` (`file:///...`) back to a local filesystem path. */
export function cdpUrlToPath(url: string): string {
  if (url.startsWith('file://')) {
    try {
      return fileURLToPath(url);
    } catch {
      return url;
    }
  }
  return url;
}

/** Formats a CDP `RemoteObject` for the VS Code Variables/Watch pane. */
export function formatRemoteValue(val: CdpProperty['value']): string {
  if (!val) return 'undefined';
  if (val.type === 'undefined') return 'undefined';
  if (val.type === 'string') return JSON.stringify(val.value ?? '');
  if (val.description) return val.description;
  if (val.value !== undefined) return String(val.value);
  return val.className ?? val.type;
}
