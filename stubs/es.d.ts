// Bundled ECMAScript 2025 built-in declarations for OpenJS.

/** Represents a sequence of UTF-16 code units. */
declare interface String {
  /** Returns the length of the string in UTF-16 code units. */
  readonly length: number;
  /** Returns the character at the specified index. */
  charAt(pos: number): string;
  /** Returns the Unicode value of the character at the specified location. */
  charCodeAt(index: number): number;
  /** Returns a string that contains the concatenation of two or more strings. */
  concat(...strings: string[]): string;
  /** Returns true if searchString appears as a substring of this string. */
  includes(searchString: string, position?: number): boolean;
  /** Returns true if the sequence of elements of searchString matches the end of this string. */
  endsWith(searchString: string, endPosition?: number): boolean;
  /** Returns the position of the first occurrence of a substring. */
  indexOf(searchString: string, position?: number): number;
  /** Returns the last occurrence of a substring in the string. */
  lastIndexOf(searchString: string, position?: number): number;
  /** Matches a string with a regular expression. */
  match(regexp: string | RegExp): RegExpMatchArray | null;
  /** Pads the current string with a given string to reach targetLength. */
  padStart(maxLength: number, fillString?: string): string;
  /** Pads the current string from the end with a given string to reach targetLength. */
  padEnd(maxLength: number, fillString?: string): string;
  /** Returns a String value made from count copies appended together. */
  repeat(count: number): string;
  /** Replaces text in a string using a regular expression or search string. */
  replace(searchValue: string | RegExp, replaceValue: string): string;
  /** Replaces all instances of a substring in a string. */
  replaceAll(searchValue: string | RegExp, replaceValue: string): string;
  /** Returns a section of a string. */
  slice(start?: number, end?: number): string;
  /** Split a string into substrings using the specified separator and return them as an array. */
  split(separator: string | RegExp, limit?: number): string[];
  /** Returns true if this string starts with searchString. */
  startsWith(searchString: string, position?: number): boolean;
  /** Returns the substring at the specified location within a String object. */
  substring(start: number, end?: number): string;
  /** Converts all alphabetic characters in a string to lowercase. */
  toLowerCase(): string;
  /** Converts all alphabetic characters in a string to uppercase. */
  toUpperCase(): string;
  /** Removes leading and trailing white space and line terminator characters. */
  trim(): string;
  /** Removes leading white space and line terminator characters. */
  trimStart(): string;
  /** Removes trailing white space and line terminator characters. */
  trimEnd(): string;
  /** Returns the character at the specified relative index (supports negative indices). */
  at(index: number): string | undefined;
}

/** Represents a double-precision 64-bit IEEE 754 floating-point number. */
declare interface Number {
  /** Returns a string representing a number in fixed-point notation. */
  toFixed(fractionDigits?: number): string;
  /** Returns a string containing a number represented in exponential notation. */
  toExponential(fractionDigits?: number): string;
  /** Returns a string containing a number represented with specified significant digits. */
  toPrecision(precision?: number): string;
  /** Returns a string representation of an object. */
  toString(radix?: number): string;
}

/** Static constants and helper functions on the global Number object. */
declare interface NumberConstructor {
  /** The largest exact integer representable in JavaScript (2^53 - 1). */
  readonly MAX_SAFE_INTEGER: number;
  /** The smallest exact integer representable in JavaScript (-(2^53 - 1)). */
  readonly MIN_SAFE_INTEGER: number;
  /** The largest positive representable finite number. */
  readonly MAX_VALUE: number;
  /** The smallest positive representable number greater than zero. */
  readonly MIN_VALUE: number;
  /** The difference between 1 and the smallest value greater than 1 representable as a Number. */
  readonly EPSILON: number;
  /** Special value representing Not-a-Number. */
  readonly NaN: number;
  /** Special value representing positive infinity. */
  readonly POSITIVE_INFINITY: number;
  /** Special value representing negative infinity. */
  readonly NEGATIVE_INFINITY: number;
  /** Returns true if the value passed is an integer. */
  isInteger(number: unknown): boolean;
  /** Returns true if the value passed is a finite number. */
  isFinite(number: unknown): boolean;
  /** Returns true if the value passed is NaN. */
  isNaN(number: unknown): boolean;
  /** Returns true if the value passed is a safe integer. */
  isSafeInteger(number: unknown): boolean;
  /** Converts a string to an integer using the optional radix. */
  parseInt(string: string, radix?: number): number;
  /** Converts a string to a floating-point number. */
  parseFloat(string: string): number;
}
/** The global Number constructor and numeric helper namespace. */
declare const Number: NumberConstructor;

/** Represents an ordered list of elements. */
declare interface Array<T> {
  /** Gets or sets the number of elements in the array. */
  readonly length: number;
  /** Appends new elements to the end of an array, and returns the new length. */
  push(...items: T[]): number;
  /** Removes the last element from an array and returns it. */
  pop(): T | undefined;
  /** Removes the first element from an array and returns it. */
  shift(): T | undefined;
  /** Inserts new elements at the start of an array, and returns the new length. */
  unshift(...items: T[]): number;
  /** Combines two or more arrays. */
  concat(...items: T[]): T[];
  /** Adds all the elements of an array into a string separated by separator. */
  join(separator?: string): string;
  /** Reverses the elements in an array in place. */
  reverse(): T[];
  /** Returns a copy of a section of an array. */
  slice(start?: number, end?: number): T[];
  /** Sorts an array in place. */
  sort(compareFn?: (a: T, b: T) => number): T[];
  /** Removes elements from an array and optionally inserts new elements. */
  splice(start: number, deleteCount?: number, ...items: T[]): T[];
  /** Returns the index of the first occurrence of a value in an array, or -1. */
  indexOf(searchElement: T, fromIndex?: number): number;
  /** Determines whether an array includes a certain element. */
  includes(searchElement: T, fromIndex?: number): boolean;
  /** Calls a defined callback function on each element of an array, returning a new array. */
  map<U>(callbackfn: (value: T, index: number, array: T[]) => U): U[];
  /** Returns the elements of an array that meet the condition specified in a callback function. */
  filter(predicate: (value: T, index: number, array: T[]) => unknown): T[];
  /** Calls the specified callback function for all elements in an array, accumulating a result. */
  reduce<U>(callbackfn: (previousValue: U, currentValue: T, currentIndex: number, array: T[]) => U, initialValue: U): U;
  /** Performs the specified action for each element in an array. */
  forEach(callbackfn: (value: T, index: number, array: T[]) => void): void;
  /** Returns the first element that satisfies the provided testing function. */
  find(predicate: (value: T, index: number, obj: T[]) => unknown): T | undefined;
  /** Returns the index of the first element that satisfies the provided testing function. */
  findIndex(predicate: (value: T, index: number, obj: T[]) => unknown): number;
  /** Determines whether the specified callback returns true for any element. */
  some(predicate: (value: T, index: number, array: T[]) => unknown): boolean;
  /** Determines whether all members of an array satisfy the specified test. */
  every(predicate: (value: T, index: number, array: T[]) => unknown): boolean;
  /** Calls a callback on each element and flattens the result by one level. */
  flatMap<U>(callback: (value: T, index: number, array: T[]) => U | U[]): U[];
  /** Returns a new array with all sub-array elements concatenated recursively. */
  flat(depth?: number): unknown[];
  /** Returns the element at the specified relative index (supports negative indices). */
  at(index: number): T | undefined;
  /** Returns the last element that satisfies the provided testing function. */
  findLast(predicate: (value: T, index: number, obj: T[]) => unknown): T | undefined;
  /** Returns the index of the last element that satisfies the provided testing function. */
  findLastIndex(predicate: (value: T, index: number, obj: T[]) => unknown): number;
  /** Returns a new array with elements in reversed order without mutating the original. */
  toReversed(): T[];
  /** Returns a new array with elements sorted without mutating the original. */
  toSorted(compareFn?: (a: T, b: T) => number): T[];
  /** Returns a new array with elements removed/replaced without mutating the original. */
  toSpliced(start: number, deleteCount?: number, ...items: T[]): T[];
  /** Returns a new array with the element at the given index replaced by value. */
  with(index: number, value: T): T[];
}

/** Static factory and predicate methods on the global Array object. */
declare interface ArrayConstructor {
  /** Determines whether the passed value is an Array. */
  isArray(arg: unknown): arg is unknown[];
  /** Creates a new Array instance from an iterable or array-like object. */
  from<T>(iterable: Iterable<T>): T[];
  /** Creates a new Array instance with a variable number of arguments. */
  of<T>(...items: T[]): T[];
}
/** The global Array constructor. */
declare const Array: ArrayConstructor;

/** Static object-inspection and manipulation methods on the global Object object. */
declare interface ObjectConstructor {
  /** Returns the names of the enumerable string properties of an object. */
  keys(o: object): string[];
  /** Returns an array of values of the enumerable own properties of an object. */
  values<T>(o: Record<string, T>): T[];
  /** Returns an array of key/values of the enumerable own properties of an object. */
  entries<T>(o: Record<string, T>): [string, T][];
  /** Returns an object created by key-value entries for properties and methods. */
  fromEntries<T>(entries: Iterable<[string, T]>): Record<string, T>;
  /** Copy the values of all enumerable own properties from source objects to a target object. */
  assign<T, U>(target: T, source: U): T & U;
  /** Prevents the modification of existing property attributes and values. */
  freeze<T>(o: T): Readonly<T>;
  /** Determines whether an object has a property with the specified name. */
  hasOwn(o: object, v: PropertyKey): boolean;
  /** Creates a new object using an existing object as its prototype. */
  create(o: object | null): unknown;
  /** Defines a new property directly on an object, or modifies an existing property. */
  defineProperty<T>(o: T, p: PropertyKey, attributes: Record<string, unknown>): T;
  /** Determines whether two values are the same value (SameValue algorithm). */
  is(value1: unknown, value2: unknown): boolean;
  /** Groups elements of an iterable according to string keys returned by a callback. */
  groupBy<K extends PropertyKey, T>(items: Iterable<T>, keySelector: (item: T, index: number) => K): Record<K, T[]>;
}
/** The global Object constructor and helper namespace. */
declare const Object: ObjectConstructor;

/** Represents the completion of an asynchronous operation. */
declare interface Promise<T> {
  /** Attaches callbacks for the resolution and/or rejection of the Promise. */
  then<TResult1 = T>(onfulfilled?: (value: T) => TResult1 | Promise<TResult1>, onrejected?: (reason: unknown) => unknown): Promise<TResult1>;
  /** Attaches a callback for only the rejection of the Promise. */
  catch<TResult = never>(onrejected?: (reason: unknown) => TResult | Promise<TResult>): Promise<T | TResult>;
  /** Attaches a callback that is invoked when the Promise is settled. */
  finally(onfinally?: () => void): Promise<T>;
}

/** Static combinators and factories on the global Promise object. */
declare interface PromiseConstructor {
  /** Creates a Promise that is resolved with an array of results when all provided Promises resolve. */
  all<T>(values: Iterable<T | Promise<T>>): Promise<T[]>;
  /** Creates a Promise that resolves when all provided Promises have settled. */
  allSettled<T>(values: Iterable<T | Promise<T>>): Promise<unknown[]>;
  /** Creates a Promise that is resolved or rejected when any of the provided Promises settle. */
  race<T>(values: Iterable<T | Promise<T>>): Promise<T>;
  /** Creates a new resolved promise. */
  resolve<T>(value: T | Promise<T>): Promise<T>;
  /** Creates a new rejected promise for the provided reason. */
  reject<T = never>(reason?: unknown): Promise<T>;
  /** Resolves as soon as any of the promises in the iterable fulfills. */
  any<T>(values: Iterable<T | Promise<T>>): Promise<T>;
  /** Returns an object containing a new Promise and its `resolve` and `reject` functions. */
  withResolvers<T>(): { promise: Promise<T>; resolve: (value: T | Promise<T>) => void; reject: (reason?: unknown) => void };
}
/** The global Promise constructor. */
declare const Promise: PromiseConstructor;

/** Holds key-value pairs and remembers the original insertion order of the keys. */
declare interface Map<K, V> {
  /** The number of key-value pairs in the Map. */
  readonly size: number;
  /** Returns the value associated with the specified key, or undefined. */
  get(key: K): V | undefined;
  /** Adds or updates an entry with the specified key and value. */
  set(key: K, value: V): Map<K, V>;
  /** Returns a boolean indicating whether an element with the specified key exists. */
  has(key: K): boolean;
  /** Removes the specified element from the Map and returns true if it existed. */
  delete(key: K): boolean;
  /** Removes all elements from the Map. */
  clear(): void;
  /** Returns an iterable of keys in the Map. */
  keys(): Iterable<K>;
  /** Returns an iterable of values in the Map. */
  values(): Iterable<V>;
  /** Returns an iterable of `[key, value]` pairs in the Map. */
  entries(): Iterable<[K, V]>;
  /** Executes a provided function once per key/value pair in the Map. */
  forEach(callbackfn: (value: V, key: K, map: Map<K, V>) => void): void;
}

/** Collection of unique values of any type in insertion order. */
declare interface Set<T> {
  /** The number of unique values in the Set. */
  readonly size: number;
  /** Appends a new element with the given value to the Set. */
  add(value: T): Set<T>;
  /** Returns a boolean indicating whether an element with the specified value exists. */
  has(value: T): boolean;
  /** Removes the specified value from the Set and returns true if it existed. */
  delete(value: T): boolean;
  /** Removes all elements from the Set. */
  clear(): void;
  /** Returns an iterable of values in the Set. */
  values(): Iterable<T>;
  /** Executes a provided function once for each value in the Set. */
  forEach(callbackfn: (value: T, value2: T, set: Set<T>) => void): void;
  /** Returns a new Set containing elements present in either this Set or other. */
  union<U>(other: Set<U>): Set<T | U>;
  /** Returns a new Set containing elements present in both this Set and other. */
  intersection<U>(other: Set<U>): Set<T & U>;
  /** Returns a new Set containing elements in this Set that are not in other. */
  difference<U>(other: Set<U>): Set<T>;
  /** Returns true if all elements in this Set are also in other. */
  isSubsetOf(other: Set<unknown>): boolean;
  /** Returns true if all elements in other are also in this Set. */
  isSupersetOf(other: Set<unknown>): boolean;
}

/** Represents a regular expression pattern for matching text. */
declare interface RegExp {
  /** The text of the regular expression pattern without delimiters or flags. */
  readonly source: string;
  /** A string containing the flags of this regular expression. */
  readonly flags: string;
  /** Whether the `g` (global) flag is set. */
  readonly global: boolean;
  /** Whether the `i` (case-insensitive) flag is set. */
  readonly ignoreCase: boolean;
  /** Whether the `m` (multiline) flag is set. */
  readonly multiline: boolean;
  /** The index at which to start the next match for global or sticky regexes. */
  lastIndex: number;
  /** Executes a search on a string using a regular expression pattern. */
  exec(string: string): RegExpExecArray | null;
  /** Returns a Boolean value that indicates whether or not a pattern exists in a searched string. */
  test(string: string): boolean;
}

/** Represents a single moment in time in a platform-independent format. */
declare interface Date {
  /** Returns the stored time value in milliseconds since the Unix epoch. */
  getTime(): number;
  /** Returns the four-digit year using local time. */
  getFullYear(): number;
  /** Returns the zero-based month (0-11) using local time. */
  getMonth(): number;
  /** Returns the day of the month (1-31) using local time. */
  getDate(): number;
  /** Returns the hours (0-23) using local time. */
  getHours(): number;
  /** Returns the minutes (0-59) using local time. */
  getMinutes(): number;
  /** Returns the seconds (0-59) using local time. */
  getSeconds(): number;
  /** Returns the date formatted as an ISO 8601 string in UTC. */
  toISOString(): string;
  /** Returns the date portion as a human-readable string in local time. */
  toDateString(): string;
  /** Returns a locale-sensitive string representation of the date and time. */
  toLocaleString(): string;
}

/** Static methods for creating and parsing Date timestamps. */
declare interface DateConstructor {
  /** Creates a new Date representing the current date and time or the given value. */
  new (value?: number | string | Date): Date;
  /** Returns the number of milliseconds elapsed since the Unix epoch (1970-01-01T00:00:00Z). */
  now(): number;
  /** Parses a string representation of a date and returns milliseconds since the Unix epoch. */
  parse(s: string): number;
  /** Returns the number of milliseconds since the Unix epoch for the given UTC components. */
  UTC(year: number, monthIndex: number, date?: number, hours?: number, minutes?: number, seconds?: number, ms?: number): number;
}
/** The global Date constructor. */
declare const Date: DateConstructor;

/** Base error object thrown when a runtime error occurs. */
declare interface Error {
  /** The error type name (e.g. "TypeError"). */
  name: string;
  /** A human-readable description of the error. */
  message: string;
  /** The captured call stack trace, if available. */
  stack?: string;
  /** The underlying cause of this error, if provided. */
  cause?: unknown;
}
/** Represents an error when an operation could not be performed, typically when a value is not of the expected type. */
declare class TypeError implements Error {
  /** The error name ("TypeError"). */
  name: string;
  /** A human-readable description of the error. */
  message: string;
  /** Creates a new TypeError with an optional message and options. */
  constructor(message?: string, options?: { cause?: unknown });
}
/** Represents an error when a numeric value or parameter is outside its valid range. */
declare class RangeError implements Error {
  /** The error name ("RangeError"). */
  name: string;
  /** A human-readable description of the error. */
  message: string;
  /** Creates a new RangeError with an optional message and options. */
  constructor(message?: string, options?: { cause?: unknown });
}
/** Represents an error when trying to interpret syntactically invalid code. */
declare class SyntaxError implements Error {
  /** The error name ("SyntaxError"). */
  name: string;
  /** A human-readable description of the error. */
  message: string;
  /** Creates a new SyntaxError with an optional message and options. */
  constructor(message?: string, options?: { cause?: unknown });
}
/** Represents an error when a non-existent variable is referenced. */
declare class ReferenceError implements Error {
  /** The error name ("ReferenceError"). */
  name: string;
  /** A human-readable description of the error. */
  message: string;
  /** Creates a new ReferenceError with an optional message and options. */
  constructor(message?: string, options?: { cause?: unknown });
}
/** Represents several errors wrapped in a single error (e.g. thrown by `Promise.any()`). */
declare class AggregateError implements Error {
  /** The error name ("AggregateError"). */
  name: string;
  /** A human-readable description of the error. */
  message: string;
  /** The array of individual errors wrapped by this AggregateError. */
  errors: unknown[];
  /** Creates a new AggregateError wrapping an iterable of errors. */
  constructor(errors: Iterable<unknown>, message?: string, options?: { cause?: unknown });
}

/** Built-in object with mathematical constants and functions. */
declare interface Math {
  /** Euler's number, the base of natural logarithms (~2.718). */
  readonly E: number;
  /** The natural logarithm of 10 (~2.303). */
  readonly LN10: number;
  /** The natural logarithm of 2 (~0.693). */
  readonly LN2: number;
  /** The ratio of the circumference of a circle to its diameter (~3.14159). */
  readonly PI: number;
  /** The square root of 2 (~1.414). */
  readonly SQRT2: number;
  /** Returns the absolute value of a number. */
  abs(x: number): number;
  /** Returns the smallest integer greater than or equal to a number. */
  ceil(x: number): number;
  /** Returns the greatest integer less than or equal to a number. */
  floor(x: number): number;
  /** Returns the value of a number rounded to the nearest integer. */
  round(x: number): number;
  /** Returns the largest of zero or more numbers. */
  max(...values: number[]): number;
  /** Returns the smallest of zero or more numbers. */
  min(...values: number[]): number;
  /** Returns base raised to the exponent power. */
  pow(x: number, y: number): number;
  /** Returns the square root of a number. */
  sqrt(x: number): number;
  /** Returns a pseudorandom number between 0 (inclusive) and 1 (exclusive). */
  random(): number;
  /** Returns the integer part of a number by removing any fractional digits. */
  trunc(x: number): number;
  /** Returns the sign of a number (-1, 0, or 1). */
  sign(x: number): number;
}
/** The global Math utility object. */
declare const Math: Math;

/** Built-in object for parsing and serializing JavaScript Object Notation (JSON). */
declare interface JSON {
  /** Converts a JavaScript Object Notation (JSON) string into an object. */
  parse(text: string, reviver?: (key: string, value: unknown) => unknown): unknown;
  /** Converts a JavaScript value to a JavaScript Object Notation (JSON) string. */
  stringify(value: unknown, replacer?: unknown, space?: string | number): string;
}
/** The global JSON utility object. */
declare const JSON: JSON;

/** Converts a string to an integer. */
declare function parseInt(string: string, radix?: number): number;
/** Converts a string to a floating-point number. */
declare function parseFloat(string: string): number;
/** Returns a Boolean value that indicates whether a value is the reserved value NaN. */
declare function isNaN(number: number): boolean;
/** Determines whether a supplied number is finite. */
declare function isFinite(number: number): boolean;
/** Encodes a text string as a valid Uniform Resource Identifier (URI). */
declare function encodeURI(uri: string): string;
/** Encodes a text string as a valid component of a Uniform Resource Identifier (URI). */
declare function encodeURIComponent(uriComponent: string | number | boolean): string;
/** Gets the unencoded version of an encoded Uniform Resource Identifier (URI). */
declare function decodeURI(encodedURI: string): string;
/** Gets the unencoded version of an encoded component of a URI. */
declare function decodeURIComponent(encodedURIComponent: string): string;
/** Creates a deep clone of a given value using the structured clone algorithm. */
declare function structuredClone<T>(value: T): T;

/** The primitive value representing an uninitialized or absent value. */
declare const undefined: undefined;
/** The global Not-a-Number value. */
declare const NaN: number;
/** The global positive infinity value. */
declare const Infinity: number;
/** The standard global `this` object across environments (browser, Node.js, workers). */
declare const globalThis: Record<string, unknown>;

/** Static well-known symbol constants and registry methods on the global Symbol object. */
declare interface SymbolConstructor {
  /** A method that returns the default iterator for an object. */
  readonly iterator: symbol;
  /** A method that returns the default async iterator for an object. */
  readonly asyncIterator: symbol;
  /** A string value used for the default description of an object in `Object.prototype.toString()`. */
  readonly toStringTag: symbol;
  /** A method that converts an object to a corresponding primitive value. */
  readonly toPrimitive: symbol;
  /** Searches for existing symbols in the global symbol registry with the given key, or creates one. */
  for(key: string): symbol;
  /** Retrieves a shared symbol key from the global symbol registry for the given symbol. */
  keyFor(sym: symbol): string | undefined;
}
/** The global Symbol function and well-known symbol constants. */
declare const Symbol: SymbolConstructor;

/** Metadata object exposed to ECMAScript modules via `import.meta`. */
declare interface ImportMeta {
  /** The absolute `file:` or `https:` URL of the current ES module. */
  readonly url: string;
  /** The directory name of the current ES module (Node.js 20.11+). */
  readonly dirname: string;
  /** The full file path of the current ES module (Node.js 20.11+). */
  readonly filename: string;
  /** Resolves a module specifier relative to the current module URL. */
  resolve(specifier: string, parent?: string | URL): string;
}

/** Converts a value to a Boolean primitive. */
declare function Boolean(value?: unknown): boolean;
/** Converts a number, string, or boolean into an arbitrary-precision BigInt value. */
declare function BigInt(value: number | string | bigint | boolean): bigint;

/** Collection of key/value pairs in which keys are weakly referenced objects. */
interface WeakMap<K extends object, V> {
  /** Removes the specified element from the WeakMap. */
  delete(key: K): boolean;
  /** Returns the element associated with the specified key. */
  get(key: K): V | undefined;
  /** Returns a boolean indicating whether an element with the specified key exists. */
  has(key: K): boolean;
  /** Adds a new element with a specified key and value to the WeakMap. */
  set(key: K, value: V): this;
}
/** The global WeakMap constructor. */
declare const WeakMap: { new <K extends object = object, V = unknown>(entries?: readonly (readonly [K, V])[] | null): WeakMap<K, V> };

/** Collection of weakly held object values. */
interface WeakSet<T extends object> {
  /** Appends a new object to the end of the WeakSet. */
  add(value: T): this;
  /** Removes the specified object from the WeakSet. */
  delete(value: T): boolean;
  /** Returns a boolean indicating whether an object exists in the WeakSet. */
  has(value: T): boolean;
}
/** The global WeakSet constructor. */
declare const WeakSet: { new <T extends object = object>(values?: readonly T[] | null): WeakSet<T> };

/** Represents a raw binary data buffer of fixed length. */
interface ArrayBuffer {
  /** Read-only length in bytes of the ArrayBuffer. */
  readonly byteLength: number;
  /** Returns a new ArrayBuffer whose contents are a copy of this ArrayBuffer's bytes. */
  slice(begin: number, end?: number): ArrayBuffer;
}
/** The global ArrayBuffer constructor. */
declare const ArrayBuffer: {
  /** Creates a new ArrayBuffer of the given length in bytes. */
  new (byteLength: number): ArrayBuffer;
  /** Returns true if arg is a TypedArray or DataView. */
  isView(arg: unknown): boolean;
};

/** Array of 8-bit unsigned integers. */
interface Uint8Array {
  /** The number of elements in the Uint8Array. */
  readonly length: number;
  /** The length in bytes of the Uint8Array. */
  readonly byteLength: number;
  /** The offset in bytes of this view from the start of its ArrayBuffer. */
  readonly byteOffset: number;
  /** The underlying ArrayBuffer referenced by this view. */
  readonly buffer: ArrayBuffer;
  /** Returns a copy of a section of the array. */
  slice(start?: number, end?: number): Uint8Array;
  /** Returns a new Uint8Array view on the same ArrayBuffer. */
  subarray(begin?: number, end?: number): Uint8Array;
  /** Copies values from a source array into this Uint8Array. */
  set(array: ArrayLike<number>, offset?: number): void;
}
/** The global Uint8Array constructor. */
declare const Uint8Array: {
  /** Creates a new zero-filled Uint8Array of the given length. */
  new (length: number): Uint8Array;
  /** Creates a new Uint8Array from an array-like object or ArrayBuffer. */
  new (array: ArrayLike<number> | ArrayBuffer): Uint8Array;
  /** Creates a new Uint8Array from an array-like or iterable object. */
  from(arrayLike: ArrayLike<number>): Uint8Array;
};

/** Namespace for the ECMAScript Internationalization API. */
declare namespace Intl {
  /** Enables language-sensitive date and time formatting. */
  class DateTimeFormat {
    /** Creates a new DateTimeFormat for the specified locales and options. */
    constructor(locales?: string | string[], options?: Record<string, unknown>);
    /** Formats a date or timestamp according to the configured locale and options. */
    format(date?: Date | number): string;
  }
  /** Enables language-sensitive number formatting. */
  class NumberFormat {
    /** Creates a new NumberFormat for the specified locales and options. */
    constructor(locales?: string | string[], options?: Record<string, unknown>);
    /** Formats a number according to the configured locale and options. */
    format(value: number): string;
  }
  /** Enables language-sensitive string comparison. */
  class Collator {
    /** Creates a new Collator for the specified locales and options. */
    constructor(locales?: string | string[], options?: Record<string, unknown>);
    /** Compares two strings according to the sort order of this Collator. */
    compare(x: string, y: string): number;
  }
}

/** Built-in object that provides methods for interceptable JavaScript operations. */
declare namespace Reflect {
  /** Gets the value of a property on an object, like `target[propertyKey]`. */
  function get(target: object, propertyKey: string | symbol, receiver?: unknown): unknown;
  /** Sets the value of a property on an object and returns true if successful. */
  function set(target: object, propertyKey: string | symbol, value: unknown, receiver?: unknown): boolean;
  /** Returns a boolean indicating whether a property exists on an object. */
  function has(target: object, propertyKey: string | symbol): boolean;
  /** Deletes a property from an object and returns true if successful. */
  function deleteProperty(target: object, propertyKey: string | symbol): boolean;
  /** Returns an array of the target object's own property keys. */
  function ownKeys(target: object): (string | symbol)[];
}
