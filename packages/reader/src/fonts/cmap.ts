import type { FontProgram } from './index.js';
import { check, long, recover, slice, valid, word } from './reader.js';

type Lookup = (code: number) => number;
type Maps = Pick<FontProgram, 'byUnicode' | 'byMacCode' | 'bySymbolCode' | 'hasSymbolCmap'>;

function firstEndingAtOrAfter(code: number, count: number, end: (i: number) => number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (end(mid) < code) low = mid + 1;
    else high = mid;
  }
  return low;
}

function indirect(data: Uint8Array, at: number, index: number, delta: number): number {
  // In formats 2 and 4, the displacement is relative to the idRangeOffset word.
  const gid = word(data, at + word(data, at) + 2 * index);
  return gid === 0 ? 0 : (gid + delta) & 0xffff;
}

function format2(data: Uint8Array, code: number): number {
  if (code > 65535) return 0;
  const key = word(data, 6 + 2 * (code < 256 ? code : code >> 8));
  if ((key === 0) !== (code < 256) || key % 8) return 0;
  const at = 518 + key;
  const index = (code & 255) - word(data, at);
  return valid(index, word(data, at + 2)) ? indirect(data, at + 6, index, word(data, at + 4)) : 0;
}

function format4(data: Uint8Array, code: number): number {
  const count = word(data, 6) / 2;
  check(Number.isInteger(count) && 16 + count * 8 <= data.length);
  const segment = firstEndingAtOrAfter(code, count, i => word(data, 14 + 2 * i));
  if (segment === count) return 0;
  const at = 16 + 2 * (count + segment);
  const index = code - word(data, at);
  if (index < 0) return 0;
  const delta = word(data, at + 2 * count);
  const offset = at + 4 * count;
  return word(data, offset) ? indirect(data, offset, index, delta) : (code + delta) & 0xffff;
}

function subtable(bytes: Uint8Array): Lookup | undefined {
  const format = word(bytes, 0);
  const length = format >= 8 ? long(bytes, 4) : word(bytes, 2);
  const data = slice(bytes, 0, length);
  switch (format) {
    case 0: return code => code < 256 ? data[6 + code] ?? 0 : 0;
    case 2: return code => format2(data, code);
    case 4: return code => format4(data, code);
    case 6:
    case 10: {
      const start = format === 6 ? word(data, 6) : long(data, 12);
      const count = format === 6 ? word(data, 8) : long(data, 16);
      const base = format === 6 ? 10 : 20;
      return code => valid(code - start, count) ? word(data, base + 2 * (code - start)) : 0;
    }
    case 12:
    case 13: {
      const count = long(data, 12);
      check(16 + count * 12 <= length);
      return code => {
        const group = firstEndingAtOrAfter(code, count, i => long(data, 20 + i * 12));
        if (group === count) return 0;
        const at = 16 + group * 12;
        const first = long(data, at);
        return first > code ? 0 : long(data, at + 8) + (format === 12 ? code - first : 0);
      };
    }
  }
}

export function cmap(data: Uint8Array, glyphCount: number): Maps {
  const unicode: Lookup[][] = [[], [], []];
  const symbol: Lookup[] = [];
  const mac: Lookup[] = [];
  const count = data.length >= 4 ? Math.min(word(data, 2), 1024) : 0;
  for (let i = 0; i < count && 12 + 8 * i <= data.length; i++) {
    const at = 4 + 8 * i;
    const platform = word(data, at);
    const encoding = word(data, at + 2);
    const lookup = recover(() => subtable(slice(data, long(data, at + 4))), undefined);
    if (!lookup) continue;
    if (platform === 3 && encoding === 10) unicode[0]!.push(lookup);
    if (platform === 0) unicode[1]!.push(lookup);
    if (platform === 3 && encoding === 1) unicode[2]!.push(lookup);
    if (platform === 3 && encoding === 0) symbol.push(lookup);
    if (platform === 1 && encoding === 0) mac.push(lookup);
  }

  function find(tables: Lookup[], code: number): number {
    if (!valid(code, 0x110000)) return 0;
    for (const lookup of tables) {
      const gid = recover(() => lookup(code), 0);
      if (gid && valid(gid, glyphCount)) return gid;
    }
    return 0;
  }
  const all = unicode.flat();
  return {
    hasSymbolCmap: symbol.length > 0,
    byUnicode: code => find(all, code),
    byMacCode: code => find(mac, code),
    bySymbolCode(code) {
      if (!valid(code, 0x110000)) return 0;
      return find(symbol, code) || find(symbol, 0xf000 + code) || find(symbol, 0xf100 + code)
        || find(symbol, 0xf200 + code) || find(mac, code);
    },
  };
}
