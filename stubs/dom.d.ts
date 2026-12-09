// Bundled Web / DOM API declarations for OpenJS.

/** Provides access to the browser or runtime debugging console. */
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
/** The global debugging console instance. */
declare const console: Console;

/** Represents the HTTP headers of a Fetch API request or response. */
declare interface Headers {
  /** Appends a new value onto an existing header, or adds the header if it does not exist. */
  append(name: string, value: string): void;
  /** Deletes a header from this Headers object. */
  delete(name: string): void;
  /** Returns all values of a given header as a combined string, or null if not present. */
  get(name: string): string | null;
  /** Returns a boolean indicating whether a header with the given name exists. */
  has(name: string): boolean;
  /** Sets a new value for an existing header, or adds the header if it does not exist. */
  set(name: string, value: string): void;
}

/** Represents the response to a Fetch API request. */
declare interface Response {
  /** Whether the response status code is in the 200-299 range. */
  readonly ok: boolean;
  /** The HTTP status code of the response (e.g. 200). */
  readonly status: number;
  /** The HTTP status message corresponding to the status code (e.g. "OK"). */
  readonly statusText: string;
  /** The final URL of the response after any redirects. */
  readonly url: string;
  /** The Headers object associated with the response. */
  readonly headers: Headers;
  /** Parses the response body as JSON. */
  json(): Promise<unknown>;
  /** Reads the response body as UTF-8 text. */
  text(): Promise<string>;
  /** Reads the response body as an ArrayBuffer. */
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Configuration options for a `fetch()` request. */
declare interface RequestInit {
  /** The HTTP request method (e.g. "GET", "POST"). */
  method?: string;
  /** HTTP headers to send with the request. */
  headers?: Record<string, string> | Headers;
  /** The request payload body. */
  body?: string | Uint8Array | null;
  /** An AbortSignal to cancel the request. */
  signal?: AbortSignal;
}

/** A signal object that communicates with and can abort an asynchronous operation. */
declare interface AbortSignal {
  /** Whether the operation has been aborted. */
  readonly aborted: boolean;
  /** The abort reason, if the signal has been aborted. */
  readonly reason: unknown;
}

/** A controller object that allows aborting one or more web requests or async tasks. */
declare class AbortController {
  /** The AbortSignal associated with this controller. */
  readonly signal: AbortSignal;
  /** Aborts the associated signal and notifies any listeners. */
  abort(reason?: unknown): void;
}

/** Parses, constructs, normalizes, and encodes URLs according to the WHATWG URL standard. */
declare class URL {
  /** The full serialized URL string. */
  href: string;
  /** The read-only serialization of the URL's origin. */
  origin: string;
  /** The protocol scheme of the URL, including the trailing colon. */
  protocol: string;
  /** The host (hostname and optional port) of the URL. */
  host: string;
  /** The domain name or IP address of the URL. */
  hostname: string;
  /** The port number of the URL, if specified. */
  port: string;
  /** The path portion of the URL, starting with `/`. */
  pathname: string;
  /** The query string of the URL, including the leading `?`. */
  search: string;
  /** The fragment identifier of the URL, including the leading `#`. */
  hash: string;
  /** A URLSearchParams object allowing access to the decoded query arguments. */
  readonly searchParams: URLSearchParams;
  /** Creates a new URL object from a URL string and optional base URL. */
  constructor(url: string | URL, base?: string | URL);
  /** Returns the serialized URL string. */
  toString(): string;
}

/** Utility methods to work with the query string of a URL. */
declare class URLSearchParams {
  /** Appends a specified key/value pair as a new search parameter. */
  append(name: string, value: string): void;
  /** Deletes all search parameters matching the given name. */
  delete(name: string): void;
  /** Returns the first value associated with the given search parameter, or null. */
  get(name: string): string | null;
  /** Returns all values associated with the given search parameter. */
  getAll(name: string): string[];
  /** Returns a boolean indicating whether a parameter with the given name exists. */
  has(name: string): boolean;
  /** Sets the value associated with a given search parameter, replacing any existing values. */
  set(name: string, value: string): void;
  /** Returns a query string suitable for use in a URL. */
  toString(): string;
}

/** Represents any HTML element in the DOM. */
declare interface HTMLElement {
  /** The unique identifier (`id` attribute) of the element. */
  id: string;
  /** The value of the `class` attribute of the element. */
  className: string;
  /** The HTML markup contained within the element. */
  innerHTML: string;
  /** The text content of the element and its descendants. */
  textContent: string | null;
  /** Registers an event handler of a specific event type on the element. */
  addEventListener(type: string, listener: (event: Event) => void): void;
  /** Removes a previously registered event listener from the element. */
  removeEventListener(type: string, listener: (event: Event) => void): void;
  /** Returns the first descendant element matching the given CSS selector, or null. */
  querySelector(selectors: string): HTMLElement | null;
  /** Returns all descendant elements matching the given CSS selector. */
  querySelectorAll(selectors: string): HTMLElement[];
  /** Sets the value of an attribute on the element. */
  setAttribute(qualifiedName: string, value: string): void;
  /** Returns the value of a specified attribute on the element, or null. */
  getAttribute(qualifiedName: string): string | null;
  /** Sets keyboard focus on the element, if it can be focused. */
  focus(): void;
  /** Simulates a mouse click on the element. */
  click(): void;
}

/** Represents the web page loaded in the browser and serves as the entry point to the DOM tree. */
declare interface Document {
  /** Gets or sets the title of the current document. */
  title: string;
  /** The `<body>` element of the current document. */
  readonly body: HTMLElement;
  /** The `<head>` element of the current document. */
  readonly head: HTMLElement;
  /** Returns the element whose `id` property matches the specified string, or null. */
  getElementById(elementId: string): HTMLElement | null;
  /** Returns the first element within the document matching the specified CSS selector, or null. */
  querySelector(selectors: string): HTMLElement | null;
  /** Returns all elements within the document matching the specified CSS selector. */
  querySelectorAll(selectors: string): HTMLElement[];
  /** Creates the HTML element specified by tagName. */
  createElement(tagName: string): HTMLElement;
}
/** The global DOM Document representing the current page. */
declare const document: Document;

/** Represents a browser window containing a DOM document. */
declare interface Window {
  /** Reference to the document that the window contains. */
  readonly document: Document;
  /** Returns the Location object with information about the current URL. */
  readonly location: { href: string; pathname: string; search: string; hash: string };
  /** Provides access to the origin's persistent key-value storage. */
  readonly localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; clear(): void };
  /** Displays a modal alert dialog with an optional message. */
  alert(message?: unknown): void;
}
/** The global browser Window object. */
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
