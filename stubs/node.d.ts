// Bundled Node.js global & core module declarations for OpenJS.

/** Provides information about, and control over, the current Node.js process. */
declare interface Process {
  /** The command-line arguments passed when the Node.js process was launched. */
  readonly argv: string[];
  /** An object containing the user environment variables. */
  readonly env: Record<string, string | undefined>;
  /** The numeric process identifier (PID) of the current process. */
  readonly pid: number;
  /** The operating system platform on which the Node.js binary was compiled. */
  readonly platform: string;
  /** The Node.js version string (e.g. "v22.12.0"). */
  readonly version: string;
  /** Returns the current working directory of the Node.js process. */
  cwd(): string;
  /** Terminates the process synchronously with an exit status of code. */
  exit(code?: number): never;
  /** Adds callback to the next tick queue. */
  nextTick(callback: (...args: unknown[]) => void, ...args: unknown[]): void;
}
/** The global Node.js Process object. */
declare const process: Process;

/** Represents a fixed-length sequence of bytes in Node.js. */
declare interface Buffer extends Uint8Array {
  /** Decodes the Buffer to a string according to the specified character encoding. */
  toString(encoding?: string, start?: number, end?: number): string;
}

/** Static factory methods for creating and inspecting Node.js Buffers. */
declare interface BufferConstructor {
  /** Allocates a new Buffer containing the given string, array, or Uint8Array. */
  from(value: string | Uint8Array | number[], encoding?: string): Buffer;
  /** Allocates a new zero-filled (or fill-initialized) Buffer of the specified byte size. */
  alloc(size: number, fill?: string | number): Buffer;
  /** Returns a new Buffer which is the result of concatenating all Buffers in the list. */
  concat(list: Uint8Array[], totalLength?: number): Buffer;
  /** Returns true if obj is a Buffer, false otherwise. */
  isBuffer(obj: unknown): obj is Buffer;
}
/** The global Node.js Buffer constructor. */
declare const Buffer: BufferConstructor;

declare module 'node:fs' {
  /** Synchronously reads the entire contents of a file. */
  export function readFileSync(path: string, encoding?: string): string;
  /** Synchronously writes data to a file, replacing the file if it already exists. */
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  /** Synchronously appends data to a file, creating the file if it does not yet exist. */
  export function appendFileSync(path: string, data: string | Uint8Array, options?: string | { encoding?: string }): void;
  /** Returns true if the path exists, false otherwise. */
  export function existsSync(path: string): boolean;
  /** Synchronously creates a directory. */
  export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  /** Creates a unique temporary directory synchronously and returns its path. */
  export function mkdtempSync(prefix: string, options?: { encoding?: string }): string;
  /** Synchronously reads the contents of a directory. */
  export function readdirSync(path: string, options?: { withFileTypes?: boolean; recursive?: boolean }): string[];
  /** Synchronously removes files and directories. */
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  /** Synchronously returns file metadata for the given path. */
  export function statSync(path: string): { size: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; mtimeMs: number };
  /** Synchronously returns metadata for a path without following symbolic links. */
  export function lstatSync(path: string): { size: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; mtimeMs: number };
  /** Synchronously copies `src` to `dest`. */
  export function copyFileSync(src: string, dest: string, mode?: number): void;
  /** Synchronously copies an entire directory structure or file from `src` to `dest`. */
  export function cpSync(src: string | URL, dest: string | URL, options?: { recursive?: boolean; force?: boolean }): void;
  /** Synchronously renames a file or directory from `oldPath` to `newPath`. */
  export function renameSync(oldPath: string, newPath: string): void;
  /** Synchronously removes a file or symbolic link. */
  export function unlinkSync(path: string): void;
  /** Synchronously computes the canonical pathname by resolving symbolic links. */
  export function realpathSync(path: string): string;
  /** Opens a file for streaming reads. */
  export function createReadStream(path: string, options?: Record<string, unknown>): unknown;
  /** Opens a file for streaming writes. */
  export function createWriteStream(path: string, options?: Record<string, unknown>): unknown;
}

declare module 'node:fs/promises' {
  /** Asynchronously reads the entire contents of a file. */
  export function readFile(path: string, encoding?: string): Promise<string>;
  /** Asynchronously writes data to a file, replacing the file if it already exists. */
  export function writeFile(path: string, data: string | Uint8Array): Promise<void>;
  /** Asynchronously appends data to a file, creating the file if it does not yet exist. */
  export function appendFile(path: string, data: string | Uint8Array, options?: string | { encoding?: string }): Promise<void>;
  /** Asynchronously reads the contents of a directory. */
  export function readdir(path: string, options?: { withFileTypes?: boolean; recursive?: boolean }): Promise<string[]>;
  /** Asynchronously creates a directory. */
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
  /** Asynchronously creates a unique temporary directory and returns its path. */
  export function mkdtemp(prefix: string, options?: { encoding?: string }): Promise<string>;
  /** Asynchronously removes files and directories. */
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  /** Asynchronously returns file metadata for the given path. */
  export function stat(path: string): Promise<{ size: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; mtimeMs: number }>;
  /** Asynchronously returns metadata without following symbolic links. */
  export function lstat(path: string): Promise<{ size: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; mtimeMs: number }>;
  /** Asynchronously copies `src` to `dest`. */
  export function copyFile(src: string, dest: string, mode?: number): Promise<void>;
  /** Asynchronously copies an entire directory structure or file from `src` to `dest`. */
  export function cp(src: string | URL, dest: string | URL, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  /** Asynchronously renames a file or directory. */
  export function rename(oldPath: string, newPath: string): Promise<void>;
  /** Asynchronously removes a file or symbolic link. */
  export function unlink(path: string): Promise<void>;
  /** Tests a user's permissions for the file or directory specified by `path`. */
  export function access(path: string, mode?: number): Promise<void>;
  /** Asynchronously computes the canonical pathname by resolving symbolic links. */
  export function realpath(path: string): Promise<string>;
}

declare module 'node:path' {
  /** Joins all given path segments together using the platform-specific separator. */
  export function join(...paths: string[]): string;
  /** Resolves a sequence of paths or path segments into an absolute path. */
  export function resolve(...paths: string[]): string;
  /** Returns the directory name of a path. */
  export function dirname(path: string): string;
  /** Returns the last portion of a path. */
  export function basename(path: string, suffix?: string): string;
  /** Returns the extension of the path. */
  export function extname(path: string): string;
  /** Solves the relative path from `from` to `to`. */
  export function relative(from: string, to: string): string;
  /** Determines whether `path` is an absolute path. */
  export function isAbsolute(path: string): boolean;
  /** Normalizes the given path, resolving `'..'` and `'.'` segments. */
  export function normalize(path: string): string;
  /** Returns an object whose properties represent significant elements of the path. */
  export function parse(path: string): { root: string; dir: string; base: string; ext: string; name: string };
  /** Returns a path string from a parsed path object. */
  export function format(pathObject: { root?: string; dir?: string; base?: string; ext?: string; name?: string }): string;
  /** The platform-specific path segment separator (`\\` on Windows, `/` on POSIX). */
  export const sep: string;
  /** The platform-specific path delimiter (`;` on Windows, `:` on POSIX). */
  export const delimiter: string;
}

declare module 'node:crypto' {
  /** Generates cryptographically strong pseudorandom data. */
  export function randomBytes(size: number): Buffer;
  /** Generates a random RFC 4122 version 4 UUID. */
  export function randomUUID(): string;
  /** Creates and returns a Hash object. */
  export function createHash(algorithm: string): { update(data: string | Uint8Array): unknown; digest(encoding?: string): string };
  /** Creates and returns an Hmac object using the given algorithm and key. */
  export function createHmac(algorithm: string, key: string | Buffer): { update(data: string | Uint8Array): unknown; digest(encoding?: string): string };
}

declare module 'node:child_process' {
  /** Spawns a new process using the given command. */
  export function spawn(command: string, args?: string[], options?: { cwd?: string; env?: Record<string, string | undefined> }): unknown;
  /** Synchronously spawns a new process and returns its stdout, stderr, and status. */
  export function spawnSync(command: string, args?: string[], options?: { cwd?: string; encoding?: string }): { status: number | null; stdout: string | Buffer; stderr: string | Buffer };
  /** Spawns a command without a shell and buffers its output. */
  export function execFile(file: string, args?: string[], options?: { cwd?: string }): unknown;
  /** Synchronously spawns a command and returns its output. */
  export function execFileSync(file: string, args?: string[], options?: { cwd?: string; encoding?: string }): string | Buffer;
  /** Spawns a shell and executes a command within that shell, buffering generated output. */
  export function exec(command: string, options?: { cwd?: string }): unknown;
  /** Synchronously executes a command in a shell and returns its stdout. */
  export function execSync(command: string, options?: { cwd?: string; encoding?: string }): string | Buffer;
}

declare module 'node:events' {
  /** Base class for objects that emit named events in Node.js. */
  export class EventEmitter {
    /** Adds the listener function to the end of the listeners array for the named event. */
    on(eventName: string | symbol, listener: (...args: unknown[]) => void): this;
    /** Adds a one-time listener function for the named event. */
    once(eventName: string | symbol, listener: (...args: unknown[]) => void): this;
    /** Removes the specified listener from the listener array for the named event. */
    off(eventName: string | symbol, listener: (...args: unknown[]) => void): this;
    /** Synchronously calls each listener registered for the named event. */
    emit(eventName: string | symbol, ...args: unknown[]): boolean;
    /** Removes all listeners, or those of the specified event name. */
    removeAllListeners(event?: string | symbol): this;
  }
}

declare module 'node:stream' {
  /** Abstraction for a source from which data is consumed. */
  export class Readable {
    /** Attaches a Writable stream to this Readable stream, pushing all data to it. */
    pipe<T>(destination: T): T;
    /** Registers a listener for stream events such as `data`, `end`, and `error`. */
    on(event: string, listener: (...args: unknown[]) => void): this;
    /** Destroys the stream and optionally emits an error event. */
    destroy(error?: Error): this;
  }
  /** Abstraction for a destination to which data is written. */
  export class Writable {
    /** Writes a chunk of data to the stream and returns false if backpressure is needed. */
    write(chunk: string | Buffer | Uint8Array): boolean;
    /** Signals that no more data will be written to the Writable stream. */
    end(chunk?: string | Buffer | Uint8Array): this;
  }
  /** A Duplex stream whose output is computed from its input. */
  export class Transform extends Readable {
    /** Writes a chunk of data into the transform stream. */
    write(chunk: string | Buffer | Uint8Array): boolean;
    /** Signals that no more input data will be written to the transform stream. */
    end(chunk?: string | Buffer | Uint8Array): this;
  }
}

declare module 'node:url' {
  /** Ensures the correct decodings of percent-encoded characters and returns a platform-specific path. */
  export function fileURLToPath(url: string | URL): string;
  /** Ensures that a path is resolved absolutely and converted into a file URL. */
  export function pathToFileURL(path: string): URL;
  /** Browser-compatible WHATWG URL parser and serializer class. */
  export class URL {
    /** Creates a new URL parsed relative to an optional base URL. */
    constructor(input: string, base?: string | URL);
    /** The full serialized URL string. */
    href: string;
    /** The URL pathname segment. */
    pathname: string;
    /** The URL protocol scheme (e.g. `'file:'`, `'https:'`). */
    protocol: string;
    /** The URL hostname. */
    hostname: string;
    /** The URL port string. */
    port: string;
    /** The URL origin. */
    readonly origin: string;
    /** Mutable query string parameters for this URL. */
    readonly searchParams: URLSearchParams;
  }
  /** Provides utility methods to work with the query string of a URL. */
  export class URLSearchParams {
    /** Creates a new URLSearchParams instance. */
    constructor(init?: string | Record<string, string> | [string, string][]);
    /** Returns the first value associated with the given search parameter. */
    get(name: string): string | null;
    /** Sets the value associated with a given search parameter. */
    set(name: string, value: string): void;
    /** Returns true if a parameter with the specified name exists. */
    has(name: string): boolean;
    /** Serializes the query parameters to a URL-encoded string. */
    toString(): string;
  }
}

declare module 'node:os' {
  /** Returns the operating system platform (e.g. `'win32'`, `'linux'`, `'darwin'`). */
  export function platform(): string;
  /** Returns the operating system CPU architecture. */
  export function arch(): string;
  /** Returns the string path of the current user's home directory. */
  export function homedir(): string;
  /** Returns the operating system's default directory for temporary files. */
  export function tmpdir(): string;
  /** Returns an array of objects containing information about each logical CPU core. */
  export function cpus(): { model: string; speed: number }[];
  /** The operating system-specific end-of-line marker (`\r\n` on Windows, `\n` on POSIX). */
  export const EOL: string;
}

declare module 'node:util' {
  /** Takes a function following the error-first callback style and returns a version that returns promises. */
  export function promisify<T>(fn: (...args: unknown[]) => void): (...args: unknown[]) => Promise<T>;
  /** Returns a formatted string using the first argument as a printf-like format string. */
  export function format(format?: unknown, ...param: unknown[]): string;
  /** Returns a string representation of an object intended for debugging. */
  export function inspect(object: unknown, options?: { depth?: number; colors?: boolean }): string;
}

declare module 'node:http' {
  /** Returns a new instance of `http.Server`. */
  export function createServer(requestListener?: (req: unknown, res: unknown) => void): {
    listen(port?: number, hostname?: string, listeningListener?: () => void): unknown;
    close(callback?: (err?: Error) => void): unknown;
  };
}

declare module 'node:test' {
  /** Declares a test suite. */
  export function describe(name: string, fn: () => void | Promise<void>): void;
  /** Declares a test suite (alias for `describe`). */
  export function suite(name: string, fn: () => void | Promise<void>): void;
  /** Declares a test case. */
  export function it(name: string, fn: () => void | Promise<void>): void;
  /** Declares a test case. */
  export function test(name: string, fn: () => void | Promise<void>): void;
  /** Registers a hook that runs once before tests in the current suite. */
  export function before(fn: () => void | Promise<void>): void;
  /** Registers a hook that runs once after tests in the current suite. */
  export function after(fn: () => void | Promise<void>): void;
  /** Registers a hook that runs before each test in the current suite. */
  export function beforeEach(fn: () => void | Promise<void>): void;
  /** Registers a hook that runs after each test in the current suite. */
  export function afterEach(fn: () => void | Promise<void>): void;
}

declare module 'node:assert' {
  /** Tests equality between actual and expected values (strict in `node:assert/strict`). */
  export function equal<T>(actual: unknown, expected: T, message?: string | Error): void;
  /** Tests inequality between actual and expected values (strict in `node:assert/strict`). */
  export function notEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  /** Tests deep equality between actual and expected values (strict in `node:assert/strict`). */
  export function deepEqual<T>(actual: unknown, expected: T, message?: string | Error): void;
  /** Tests deep inequality between actual and expected values (strict in `node:assert/strict`). */
  export function notDeepEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  /** Tests strict equality (`Object.is`) between actual and expected values. */
  export function strictEqual<T>(actual: unknown, expected: T, message?: string | Error): void;
  /** Tests strict inequality (`!Object.is`) between actual and expected values. */
  export function notStrictEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  /** Tests deep strict equality between actual and expected values. */
  export function deepStrictEqual<T>(actual: unknown, expected: T, message?: string | Error): void;
  /** Tests deep strict inequality between actual and expected values. */
  export function notDeepStrictEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  /** Tests if a value is truthy. */
  export function ok(value: unknown, message?: string | Error): void;
  /** Expects the function fn to throw an error matching the optional predicate. */
  export function throws(fn: () => unknown, error?: unknown, message?: string): void;
  /** Asserts that the function `fn` does not throw an error. */
  export function doesNotThrow(fn: () => unknown, error?: unknown, message?: string): void;
  /** Awaits the async function or promise and asserts that it rejects. */
  export function rejects(asyncFn: (() => Promise<unknown>) | Promise<unknown>, error?: unknown, message?: string): Promise<void>;
  /** Awaits the async function or promise and asserts that it does not reject. */
  export function doesNotReject(asyncFn: (() => Promise<unknown>) | Promise<unknown>, error?: unknown, message?: string): Promise<void>;
  /** Expects the string input to match the regular expression. */
  export function match(string: string, regexp: RegExp, message?: string | Error): void;
  /** Expects the string input not to match the regular expression. */
  export function doesNotMatch(string: string, regexp: RegExp, message?: string | Error): void;
  /** Throws an `AssertionError` with the provided error message or default message. */
  export function fail(message?: string | Error): never;
  /** Throws `value` if `value` is not `undefined` or `null`. */
  export function ifError(value: unknown): void;
}

declare module 'node:module' {
  /** Creates a CommonJS `require` function bound to the given filename or file URL. */
  export function createRequire(filename: string | URL): (id: string) => unknown;
  /** Returns true if the given module specifier identifies a Node.js built-in module. */
  export function isBuiltin(moduleName: string): boolean;
  /** List of names of all modules provided by Node.js. */
  export const builtinModules: readonly string[];
}

declare module 'node:timers/promises' {
  /** Resolves a Promise with `value` after `delay` milliseconds. */
  export function setTimeout<T = void>(delay?: number, value?: T): Promise<T>;
  /** Resolves a Promise with `value` on the next check phase of the event loop. */
  export function setImmediate<T = void>(value?: T): Promise<T>;
}
