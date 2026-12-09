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
  /** Returns true if the path exists, false otherwise. */
  export function existsSync(path: string): boolean;
  /** Synchronously creates a directory. */
  export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  /** Synchronously reads the contents of a directory. */
  export function readdirSync(path: string): string[];
  /** Synchronously removes files and directories. */
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
}

declare module 'node:fs/promises' {
  /** Asynchronously reads the entire contents of a file. */
  export function readFile(path: string, encoding?: string): Promise<string>;
  /** Asynchronously writes data to a file, replacing the file if it already exists. */
  export function writeFile(path: string, data: string | Uint8Array): Promise<void>;
  /** Asynchronously reads the contents of a directory. */
  export function readdir(path: string): Promise<string[]>;
  /** Asynchronously creates a directory. */
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
  /** Asynchronously removes files and directories. */
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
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
  /** The platform-specific path segment separator (`\\` on Windows, `/` on POSIX). */
  export const sep: string;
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
  /** Spawns a command without a shell and buffers its output. */
  export function execFile(file: string, args?: string[], options?: { cwd?: string }): unknown;
  /** Synchronously spawns a command and returns its output. */
  export function execFileSync(file: string, args?: string[], options?: { cwd?: string; encoding?: string }): string | Buffer;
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
  /** Declares a test case. */
  export function it(name: string, fn: () => void | Promise<void>): void;
  /** Declares a test case. */
  export function test(name: string, fn: () => void | Promise<void>): void;
}

declare module 'node:assert' {
  /** Tests strict equality (`Object.is`) between actual and expected values. */
  export function strictEqual<T>(actual: unknown, expected: T, message?: string | Error): void;
  /** Tests deep strict equality between actual and expected values. */
  export function deepStrictEqual<T>(actual: unknown, expected: T, message?: string | Error): void;
  /** Tests if a value is truthy. */
  export function ok(value: unknown, message?: string | Error): void;
  /** Expects the function fn to throw an error matching the optional predicate. */
  export function throws(fn: () => unknown, error?: unknown, message?: string): void;
}
