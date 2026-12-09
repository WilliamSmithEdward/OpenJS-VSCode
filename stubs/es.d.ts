// Bundled ECMAScript 2025 built-in declarations for OpenJS.

/** Represents a sequence of UTF-16 code units. */
declare interface String {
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

declare interface NumberConstructor {
  readonly MAX_SAFE_INTEGER: number;
  readonly MIN_SAFE_INTEGER: number;
  readonly MAX_VALUE: number;
  readonly MIN_VALUE: number;
  readonly EPSILON: number;
  readonly NaN: number;
  readonly POSITIVE_INFINITY: number;
  readonly NEGATIVE_INFINITY: number;
  /** Returns true if the value passed is an integer. */
  isInteger(number: unknown): boolean;
  /** Returns true if the value passed is a finite number. */
  isFinite(number: unknown): boolean;
  /** Returns true if the value passed is NaN. */
  isNaN(number: unknown): boolean;
  /** Returns true if the value passed is a safe integer. */
  isSafeInteger(number: unknown): boolean;
  parseInt(string: string, radix?: number): number;
  parseFloat(string: string): number;
}
declare const Number: NumberConstructor;

/** Represents an ordered list of elements. */
declare interface Array<T> {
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
}

declare interface ArrayConstructor {
  /** Determines whether the passed value is an Array. */
  isArray(arg: unknown): arg is unknown[];
  /** Creates a new Array instance from an iterable or array-like object. */
  from<T>(iterable: Iterable<T>): T[];
  /** Creates a new Array instance with a variable number of arguments. */
  of<T>(...items: T[]): T[];
}
declare const Array: ArrayConstructor;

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
}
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
}
declare const Promise: PromiseConstructor;

declare interface Map<K, V> {
  readonly size: number;
  get(key: K): V | undefined;
  set(key: K, value: V): Map<K, V>;
  has(key: K): boolean;
  delete(key: K): boolean;
  clear(): void;
  keys(): Iterable<K>;
  values(): Iterable<V>;
  entries(): Iterable<[K, V]>;
  forEach(callbackfn: (value: V, key: K, map: Map<K, V>) => void): void;
}

declare interface Set<T> {
  readonly size: number;
  add(value: T): Set<T>;
  has(value: T): boolean;
  delete(value: T): boolean;
  clear(): void;
  values(): Iterable<T>;
  forEach(callbackfn: (value: T, value2: T, set: Set<T>) => void): void;
}

declare interface RegExp {
  readonly source: string;
  readonly flags: string;
  readonly global: boolean;
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  lastIndex: number;
  /** Executes a search on a string using a regular expression pattern. */
  exec(string: string): RegExpExecArray | null;
  /** Returns a Boolean value that indicates whether or not a pattern exists in a searched string. */
  test(string: string): boolean;
}

declare interface Date {
  getTime(): number;
  getFullYear(): number;
  getMonth(): number;
  getDate(): number;
  getHours(): number;
  getMinutes(): number;
  getSeconds(): number;
  toISOString(): string;
  toDateString(): string;
  toLocaleString(): string;
}

declare interface Error {
  name: string;
  message: string;
  stack?: string;
  cause?: unknown;
}

declare interface Math {
  readonly E: number;
  readonly LN10: number;
  readonly LN2: number;
  readonly PI: number;
  readonly SQRT2: number;
  abs(x: number): number;
  ceil(x: number): number;
  floor(x: number): number;
  round(x: number): number;
  max(...values: number[]): number;
  min(...values: number[]): number;
  pow(x: number, y: number): number;
  sqrt(x: number): number;
  random(): number;
  trunc(x: number): number;
  sign(x: number): number;
}
declare const Math: Math;

declare interface JSON {
  /** Converts a JavaScript Object Notation (JSON) string into an object. */
  parse(text: string, reviver?: (key: string, value: unknown) => unknown): unknown;
  /** Converts a JavaScript value to a JavaScript Object Notation (JSON) string. */
  stringify(value: unknown, replacer?: unknown, space?: string | number): string;
}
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

declare const undefined: undefined;
declare const NaN: number;
declare const Infinity: number;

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
declare const WeakSet: { new <T extends object = object>(values?: readonly T[] | null): WeakSet<T> };

/** Represents a raw binary data buffer of fixed length. */
interface ArrayBuffer {
  /** Read-only length in bytes of the ArrayBuffer. */
  readonly byteLength: number;
  /** Returns a new ArrayBuffer whose contents are a copy of this ArrayBuffer's bytes. */
  slice(begin: number, end?: number): ArrayBuffer;
}
declare const ArrayBuffer: {
  new (byteLength: number): ArrayBuffer;
  isView(arg: unknown): boolean;
};

/** Array of 8-bit unsigned integers. */
interface Uint8Array {
  readonly length: number;
  readonly byteLength: number;
  readonly byteOffset: number;
  readonly buffer: ArrayBuffer;
  /** Returns a copy of a section of the array. */
  slice(start?: number, end?: number): Uint8Array;
  /** Returns a new Uint8Array view on the same ArrayBuffer. */
  subarray(begin?: number, end?: number): Uint8Array;
  /** Copies values from a source array into this Uint8Array. */
  set(array: ArrayLike<number>, offset?: number): void;
}
declare const Uint8Array: {
  new (length: number): Uint8Array;
  new (array: ArrayLike<number> | ArrayBuffer): Uint8Array;
  from(arrayLike: ArrayLike<number>): Uint8Array;
};

/** Namespace for the ECMAScript Internationalization API. */
declare namespace Intl {
  class DateTimeFormat {
    constructor(locales?: string | string[], options?: Record<string, unknown>);
    format(date?: Date | number): string;
  }
  class NumberFormat {
    constructor(locales?: string | string[], options?: Record<string, unknown>);
    format(value: number): string;
  }
  class Collator {
    constructor(locales?: string | string[], options?: Record<string, unknown>);
    compare(x: string, y: string): number;
  }
}

/** Built-in object that provides methods for interceptable JavaScript operations. */
declare namespace Reflect {
  function get(target: object, propertyKey: string | symbol, receiver?: unknown): unknown;
  function set(target: object, propertyKey: string | symbol, value: unknown, receiver?: unknown): boolean;
  function has(target: object, propertyKey: string | symbol): boolean;
  function deleteProperty(target: object, propertyKey: string | symbol): boolean;
  function ownKeys(target: object): (string | symbol)[];
}
