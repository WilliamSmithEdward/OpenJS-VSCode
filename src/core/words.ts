/**
 * A per-file Bloom filter of identifier words so workspace-wide reference
 * searches skip files that cannot mention a symbol without reading or parsing
 * them. Costs ~1 bit per character of source and only errs towards "may mention".
 */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function wordCode(code: number, inWord: boolean): number {
  if (code >= 65 && code <= 90) {
    return code | 32;
  }
  return (code >= 97 && code <= 122) || code === 95 || code === 36 || code >= 128 || (inWord && code >= 48 && code <= 57) ? code : 0;
}

function hashOf(word: string): number {
  let hash = FNV_OFFSET;
  for (let i = 0; i < word.length; i++) {
    hash = Math.imul(hash ^ (wordCode(word.charCodeAt(i), true) || word.charCodeAt(i)), FNV_PRIME);
  }
  return hash;
}

const second = (hash: number): number => (hash >>> 16) | (hash << 16);

export function wordFilter(src: string): Uint32Array {
  let size = 256;
  while (size < src.length) {
    size <<= 1;
  }
  const bits = new Uint32Array(size >>> 5);
  const mask = size - 1;
  let hash = FNV_OFFSET;
  let inWord = false;
  for (let i = 0; i <= src.length; i++) {
    const code = i < src.length ? wordCode(src.charCodeAt(i), inWord) : 0;
    if (code !== 0) {
      hash = Math.imul(hash ^ code, FNV_PRIME);
      inWord = true;
    } else if (inWord) {
      const other = second(hash);
      bits[(hash & mask) >>> 5] |= 1 << (hash & 31);
      bits[(other & mask) >>> 5] |= 1 << (other & 31);
      hash = FNV_OFFSET;
      inWord = false;
    }
  }
  return bits;
}

export function mayMention(filter: Uint32Array, word: string): boolean {
  const clean = word.startsWith('#') ? word.slice(1) : word;
  if (!clean) return false;
  const mask = filter.length * 32 - 1;
  const hash = hashOf(clean);
  const other = second(hash);
  return (filter[(hash & mask) >>> 5] & (1 << (hash & 31))) !== 0 && (filter[(other & mask) >>> 5] & (1 << (other & 31))) !== 0;
}
