// Bundled Web / DOM API declarations for OpenJS.

declare interface Console {
  /** Outputs a message to the console. */
  log(...data: unknown[]): void;
  /** Outputs an informational message to the console. */
  info(...data: unknown[]): void;
  /** Outputs a warning message to the console. */
  warn(...data: unknown[]): void;
  /** Outputs an error message to the console. */
  error(...data: unknown[]): void;
  /** Outputs a debug message to the console. */
  debug(...data: unknown[]): void;
  /** Displays tabular data as a table. */
  table(tabularData?: unknown, properties?: string[]): void;
  /** Starts a timer you can use to track how long an operation takes. */
  time(label?: string): void;
  /** Stops a timer that was previously started by calling console.time(). */
  timeEnd(label?: string): void;
  /** Logs an error message if the assertion is false. */
  assert(condition?: boolean, ...data: unknown[]): void;
  /** Prints a stack trace. */
  trace(...data: unknown[]): void;
}
declare const console: Console;

declare interface Headers {
  append(name: string, value: string): void;
  delete(name: string): void;
  get(name: string): string | null;
  has(name: string): boolean;
  set(name: string, value: string): void;
}

declare interface Response {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly headers: Headers;
  /** Parses the response body as JSON. */
  json(): Promise<unknown>;
  /** Reads the response body as UTF-8 text. */
  text(): Promise<string>;
  /** Reads the response body as an ArrayBuffer. */
  arrayBuffer(): Promise<ArrayBuffer>;
}

declare interface RequestInit {
  method?: string;
  headers?: Record<string, string> | Headers;
  body?: string | Uint8Array | null;
  signal?: AbortSignal;
}

declare interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
}

declare class AbortController {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

declare class URL {
  href: string;
  origin: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  readonly searchParams: URLSearchParams;
  constructor(url: string | URL, base?: string | URL);
  toString(): string;
}

declare class URLSearchParams {
  append(name: string, value: string): void;
  delete(name: string): void;
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string): boolean;
  set(name: string, value: string): void;
  toString(): string;
}

declare interface HTMLElement {
  id: string;
  className: string;
  innerHTML: string;
  textContent: string | null;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  querySelector(selectors: string): HTMLElement | null;
  querySelectorAll(selectors: string): HTMLElement[];
  setAttribute(qualifiedName: string, value: string): void;
  getAttribute(qualifiedName: string): string | null;
  focus(): void;
  click(): void;
}

declare interface Document {
  title: string;
  readonly body: HTMLElement;
  readonly head: HTMLElement;
  getElementById(elementId: string): HTMLElement | null;
  querySelector(selectors: string): HTMLElement | null;
  querySelectorAll(selectors: string): HTMLElement[];
  createElement(tagName: string): HTMLElement;
}
declare const document: Document;

declare interface Window {
  readonly document: Document;
  readonly location: { href: string; pathname: string; search: string; hash: string };
  readonly localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; clear(): void };
  alert(message?: unknown): void;
}
declare const window: Window;

/** Starts the process of fetching a resource from the network. */
declare function fetch(input: string | URL, init?: RequestInit): Promise<Response>;
/** Sets a timer which executes a function once the timer expires. */
declare function setTimeout(handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): number;
/** Cancels a timeout previously established by calling setTimeout(). */
declare function clearTimeout(id?: number): void;
/** Repeatedly calls a function with a fixed time delay between each call. */
declare function setInterval(handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): number;
/** Cancels a timed, repeating action previously established by setInterval(). */
declare function clearInterval(id?: number): void;
/** Queues a microtask to be executed at a safe time prior to control returning to the event loop. */
declare function queueMicrotask(callback: () => void): void;
