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
  /** Live DOMTokenList of the element's CSS classes. */
  readonly classList: DOMTokenList;
  /** Read/write map of custom `data-*` attributes on the element. */
  readonly dataset: DOMStringMap;
  /** The HTML markup contained within the element. */
  innerHTML: string;
  /** The text content of the element and its descendants. */
  textContent: string | null;
  /** The rendered text content of the element. */
  innerText: string;
  /** Whether the element is hidden from rendering. */
  hidden: boolean;
  /** The parent element of this element, or null. */
  readonly parentElement: HTMLElement | null;
  /** The child elements of this element. */
  readonly children: HTMLElement[];
  /** Registers an event handler of a specific event type on the element. */
  addEventListener(type: string, listener: (event: Event) => void, options?: boolean | { capture?: boolean; once?: boolean; passive?: boolean; signal?: AbortSignal }): void;
  /** Removes a previously registered event listener from the element. */
  removeEventListener(type: string, listener: (event: Event) => void): void;
  /** Dispatches an Event at this element, invoking affected event listeners. */
  dispatchEvent(event: Event): boolean;
  /** Returns the first descendant element matching the given CSS selector, or null. */
  querySelector(selectors: string): HTMLElement | null;
  /** Returns all descendant elements matching the given CSS selector. */
  querySelectorAll(selectors: string): HTMLElement[];
  /** Returns the closest ancestor element (or itself) matching the given CSS selector. */
  closest(selectors: string): HTMLElement | null;
  /** Returns true if the element would be selected by the specified CSS selector. */
  matches(selectors: string): boolean;
  /** Sets the value of an attribute on the element. */
  setAttribute(qualifiedName: string, value: string): void;
  /** Returns the value of a specified attribute on the element, or null. */
  getAttribute(qualifiedName: string): string | null;
  /** Removes the named attribute from the element. */
  removeAttribute(qualifiedName: string): void;
  /** Returns true if the element has the specified attribute. */
  hasAttribute(qualifiedName: string): boolean;
  /** Removes the element from its parent in the DOM tree. */
  remove(): void;
  /** Sets keyboard focus on the element, if it can be focused. */
  focus(): void;
  /** Removes keyboard focus from the element. */
  blur(): void;
  /** Simulates a mouse click on the element. */
  click(): void;
}

/** Represents a space-separated list of tokens such as an element's `classList`. */
declare interface DOMTokenList {
  /** The number of tokens in the list. */
  readonly length: number;
  /** Adds one or more tokens to the list. */
  add(...tokens: string[]): void;
  /** Removes one or more tokens from the list. */
  remove(...tokens: string[]): void;
  /** Toggles a token in the list and returns whether it is now present. */
  toggle(token: string, force?: boolean): boolean;
  /** Returns true if the list contains the given token. */
  contains(token: string): boolean;
  /** Replaces an existing token with a new token and returns true if replaced. */
  replace(token: string, newToken: string): boolean;
}

/** Map of custom `data-*` attributes accessible via `element.dataset`. */
declare interface DOMStringMap {
  [name: string]: string | undefined;
}

/** Represents an event dispatched in the DOM. */
declare class Event {
  /** The name identifying the type of event (e.g. "click"). */
  readonly type: string;
  /** Reference to the object onto which the event was originally dispatched. */
  readonly target: HTMLElement | null;
  /** Reference to the currently registered target for the event. */
  readonly currentTarget: HTMLElement | null;
  /** Whether `preventDefault()` has been called on this event. */
  readonly defaultPrevented: boolean;
  /** Creates a new Event of the specified type. */
  constructor(type: string, eventInitDict?: { bubbles?: boolean; cancelable?: boolean; composed?: boolean });
  /** Cancels the event if it is cancelable, stopping the browser's default action. */
  preventDefault(): void;
  /** Prevents further propagation of the current event in the capturing and bubbling phases. */
  stopPropagation(): void;
  /** Prevents other listeners of the same event from being called. */
  stopImmediatePropagation(): void;
}

/** Represents an event initialized by an application with custom payload data. */
declare class CustomEvent<T = unknown> extends Event {
  /** The custom data passed when initializing the event. */
  readonly detail: T;
  /** Creates a new CustomEvent with an optional `detail` payload. */
  constructor(type: string, eventInitDict?: { detail?: T; bubbles?: boolean; cancelable?: boolean; composed?: boolean });
}

/** Represents a keyboard interaction event. */
declare interface KeyboardEvent extends Event {
  /** The value of the key pressed by the user (e.g. "Enter", "Escape"). */
  readonly key: string;
  /** The physical key code on the keyboard (e.g. "KeyA", "Space"). */
  readonly code: string;
  /** Whether the Control key was active when the event was generated. */
  readonly ctrlKey: boolean;
  /** Whether the Shift key was active when the event was generated. */
  readonly shiftKey: boolean;
  /** Whether the Alt key was active when the event was generated. */
  readonly altKey: boolean;
  /** Whether the Meta (Command/Windows) key was active when the event was generated. */
  readonly metaKey: boolean;
}

/** Represents a pointing-device interaction event such as a click or move. */
declare interface MouseEvent extends Event {
  /** Horizontal coordinate within the application's viewport. */
  readonly clientX: number;
  /** Vertical coordinate within the application's viewport. */
  readonly clientY: number;
  /** The mouse button number that was pressed (0 = primary, 2 = secondary). */
  readonly button: number;
}

/** Represents an HTML `<input>` element. */
declare interface HTMLInputElement extends HTMLElement {
  /** Current value of the form control. */
  value: string;
  /** Whether a checkbox or radio button is checked. */
  checked: boolean;
  /** Whether the control is disabled. */
  disabled: boolean;
  /** The input type (e.g. "text", "checkbox", "email"). */
  type: string;
  /** Selects all text in the input element. */
  select(): void;
}

/** Represents an HTML `<form>` element. */
declare interface HTMLFormElement extends HTMLElement {
  /** Submits the form programmatically. */
  submit(): void;
  /** Requests form submission with constraint validation and `submit` event. */
  requestSubmit(): void;
  /** Restores all form controls to their default values. */
  reset(): void;
  /** Returns true if all controls in the form satisfy their validation constraints. */
  checkValidity(): boolean;
}

/** Represents key/value pairs of form fields and their values for submission via `fetch()`. */
declare class FormData {
  /** Creates a new FormData object, optionally populated from an HTMLFormElement. */
  constructor(form?: HTMLFormElement);
  /** Appends a new value onto an existing key, or adds the key if it does not exist. */
  append(name: string, value: string | Blob, fileName?: string): void;
  /** Deletes a key and its values from the FormData object. */
  delete(name: string): void;
  /** Returns the first value associated with a given key, or null. */
  get(name: string): string | Blob | null;
  /** Returns all values associated with a given key. */
  getAll(name: string): (string | Blob)[];
  /** Returns true if the FormData object contains a certain key. */
  has(name: string): boolean;
  /** Sets a new value for an existing key, or adds the key if it does not exist. */
  set(name: string, value: string | Blob, fileName?: string): void;
}

/** Represents immutable raw binary or text data. */
declare class Blob {
  /** Size of the data contained in the Blob, in bytes. */
  readonly size: number;
  /** MIME type of the data contained in the Blob. */
  readonly type: string;
  /** Creates a new Blob from an array of parts. */
  constructor(blobParts?: (string | Uint8Array | ArrayBuffer | Blob)[], options?: { type?: string });
  /** Returns a Promise that resolves with the contents of the Blob as UTF-8 text. */
  text(): Promise<string>;
  /** Returns a Promise that resolves with the contents of the Blob as an ArrayBuffer. */
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Encodes strings into UTF-8 byte sequences (`Uint8Array`). */
declare class TextEncoder {
  /** Encodes a string into a UTF-8 `Uint8Array`. */
  encode(input?: string): Uint8Array;
}

/** Decodes byte sequences (`Uint8Array` / `ArrayBuffer`) into strings. */
declare class TextDecoder {
  /** Creates a new TextDecoder for the given encoding (default `"utf-8"`). */
  constructor(label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean });
  /** Decodes the given binary buffer into a string. */
  decode(input?: Uint8Array | ArrayBuffer): string;
}

/** Provides a full-duplex WebSocket connection to a server. */
declare class WebSocket {
  /** The current connection state (0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED). */
  readonly readyState: number;
  /** Opens a new WebSocket connection to the specified URL. */
  constructor(url: string | URL, protocols?: string | string[]);
  /** Enqueues data to be transmitted to the server over the WebSocket connection. */
  send(data: string | ArrayBuffer | Blob | Uint8Array): void;
  /** Closes the WebSocket connection. */
  close(code?: number, reason?: string): void;
  /** Registers an event listener for `open`, `message`, `error`, or `close`. */
  addEventListener(type: string, listener: (event: Event) => void): void;
}

/** High-resolution timing and performance measurement interface. */
declare interface Performance {
  /** Returns a high-resolution timestamp in milliseconds. */
  now(): number;
  /** Creates a named timestamp in the browser's performance entry buffer. */
  mark(markName: string): void;
  /** Creates a named duration measurement between two performance marks. */
  measure(measureName: string, startMark?: string, endMark?: string): void;
}
/** The global Performance measurement object. */
declare const performance: Performance;

/** Schedules a callback to be invoked before the next browser repaint. */
declare function requestAnimationFrame(callback: (time: number) => void): number;
/** Cancels an animation frame request previously scheduled with `requestAnimationFrame()`. */
declare function cancelAnimationFrame(handle: number): void;
/** Decodes a Base64-encoded ASCII string. */
declare function atob(data: string): string;
/** Encodes a binary string into Base64-encoded ASCII text. */
declare function btoa(data: string): string;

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
