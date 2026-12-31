import { charStrings, compactNumber, type Instructions } from './charstring.js';
import type { FontProgram } from './index.js';
import { expertCharset, expertEncoding, expertSubset, standardEncoding, standardStrings } from './names.js';
import { defaultMatrix, matrix, program } from './program.js';
import { check, Reader, slice, unsupported, valid } from './reader.js';

// Adobe TN 5176 §5. Offsets start at 1. Only read the pair needed by a lookup.
function readIndex(input: Reader) {
  const count = input.uint16();
  const size = count ? input.byte() : 0;
  check(!count || (size >= 1 && size <= 4), 'bad CFF offSize');
  const offsets = input.take((count + 1) * size);
  function offset(i: number): number {
    let value = 0;
    for (let j = 0; j < size; j++) value = value * 256 + offsets[i * size + j]!;
    return value - 1;
  }
  const data = input.take(count ? offset(count) : 0);
  function get(index: number) {
    check(valid(index, count), 'bad CFF index');
    const start = offset(index);
    return slice(data, start, offset(index + 1) - start);
  }
  const bias = count < 1240 ? 107 : count < 33900 ? 1131 : 32768;
  return { count, get, subr: (index: number) => get(index + bias) };
}

type Index = ReturnType<typeof readIndex>;
type Dict = Map<number, number[]>;

function real(input: Reader): number {
  let digits = '';
  while (digits.length < 64) {
    const pair = input.byte();
    // Some broken hint operands use FC inside a real. Keep scanning to
    // its terminator, but never use the resulting value for geometry.
    if (pair === 0xfc) {
      digits += '?';
      continue;
    }
    for (const digit of [pair >>> 4, pair & 15]) {
      if (digit === 15) {
        return digits ? Number(digits) : NaN;
      }
      check(digit !== 13);
      digits += digit < 10 ? String(digit) : digit === 10 ? '.' : digit === 11 ? 'e' : digit === 12 ? 'e-' : '-';
    }
  }
  check(false, 'oversized CFF real');
}

// Escape operators are keyed as 1200 + second byte.
function dictionary(bytes: Uint8Array): Dict {
  check(bytes.length <= 65535, 'oversized CFF dictionary');
  const input = new Reader(bytes);
  const dict: Dict = new Map();
  let values: number[] = [];
  while (input.left) {
    const op = input.byte();
    if (op <= 21) {
      const key = op === 12 ? 1200 + input.byte() : op;
      if (values.every(Number.isFinite)) dict.set(key, values);
      else check(key === 1203 || key === 1204 || key === 6 || key === 1209, 'invalid CFF real');
      values = [];
    } else if (op === 28) values.push(input.int16());
    else if (op === 29) values.push(input.int32());
    else if (op === 30) values.push(real(input));
    else if (op >= 32 && op < 255) values.push(compactNumber(op, input));
    else unsupported('CFF DICT operand ' + op);
    check(values.length <= 48);
  }
  return dict;
}

function at(bytes: Uint8Array, offset: number): Reader {
  check(valid(offset, bytes.length), 'bad CFF offset');
  return new Reader(bytes, offset);
}

function privateData(bytes: Uint8Array, dict: Dict): Partial<Instructions> {
  const entry = dict.get(18);
  if (!entry) return {};
  const [size, start] = entry;
  check(size !== undefined && start !== undefined);
  const data = dictionary(slice(bytes, start, size));
  const subrs = data.get(19)?.[0];
  return {
    defaultWidth: data.get(20)?.[0],
    nominal: data.get(21)?.[0],
    local: subrs === undefined ? undefined : readIndex(at(bytes, start + subrs)).subr,
  };
}

function charset(bytes: Uint8Array, offset: number, count: number): Uint16Array {
  const ids = new Uint16Array(count);
  if (offset === 0 || offset === 1 || offset === 2) {
    const predefined = offset === 1 ? expertCharset : expertSubset;
    for (let i = 1; i < count; i++) {
      ids[i] = offset === 0 ? (i <= 228 ? i : 0) : predefined[i] ?? 0;
    }
    return ids;
  }
  const input = at(bytes, offset);
  const format = input.byte();
  if (format > 2) unsupported('CFF charset format ' + format);
  for (let i = 1; i < count;) {
    const first = input.uint16();
    const left = format === 0 ? 0 : format === 1 ? input.byte() : input.uint16();
    check(i + left < count && first + left <= 65535);
    for (let j = 0; j <= left; j++) ids[i++] = first + j;
  }
  return ids;
}

function encoding(bytes: Uint8Array, offset: number, ids: Uint16Array): Uint16Array {
  const codes = new Uint16Array(256);
  const gid = (sid: number) => Math.max(0, ids.indexOf(sid));
  if (offset === 0 || offset === 1) {
    const predefined = offset ? expertEncoding : standardEncoding;
    for (let i = 0; i < 256; i++) if (predefined[i]) codes[i] = gid(predefined[i]!);
    return codes;
  }
  const input = at(bytes, offset);
  const flags = input.byte();
  const format = flags & 127;
  if (format > 1) unsupported('CFF encoding format ' + format);
  const count = input.byte();
  let index = 1;
  for (let i = 0; i < count; i++) {
    const first = input.byte();
    const left = format ? input.byte() : 0;
    check(first + left <= 255);
    for (let j = 0; j <= left; j++, index++) {
      if (index < ids.length) codes[first + j] = index;
    }
  }
  if (flags & 128) {
    const supplements = input.byte();
    for (let i = 0; i < supplements; i++) codes[input.byte()] = gid(input.uint16());
  }
  return codes;
}

function fdSelect(input: Reader, count: number): Uint8Array {
  const format = input.byte();
  if (format === 0) return input.take(count);
  if (format !== 3) return unsupported('FDSelect format ' + format);
  const ranges = input.uint16();
  const selected = new Uint8Array(count);
  let start = input.uint16();
  // A range beginning at glyph one leaves only .notdef in the default FD.
  check(start === 0 || start === 1);
  for (let i = 0; i < ranges; i++) {
    const index = input.byte();
    const end = input.uint16();
    check(start < end && end <= count);
    selected.fill(index, start, end);
    start = end;
  }
  check(start === count);
  return selected;
}

function fontDictionaries(bytes: Uint8Array, top: Dict, count: number) {
  const array = readIndex(at(bytes, top.get(1236)?.[0] ?? -1));
  const selected = fdSelect(at(bytes, top.get(1237)?.[0] ?? -1), count);
  const cache = new Map<number, Partial<Instructions>>();
  return (gid: number) => {
    const index = selected[gid]!;
    let fd = cache.get(index);
    if (!fd) {
      const dict = dictionary(array.get(index));
      const transform = dict.get(1207);
      fd = privateData(bytes, dict);
      if (transform) {
        fd.transform = matrix(transform);
        // With no matrix for the whole font, a part's own 0.001 is the whole way to text space, not a further step.
        const size = Math.max(...fd.transform.slice(0, 4).map(Math.abs));
        if (!top.has(1207) && size < 0.1) fd.transform = matrix(transform.map((value) => value * 1000));
      }
      cache.set(index, fd);
    }
    return fd;
  };
}

function glyphName(strings: Index, sid: number): string | undefined {
  if (sid < standardStrings.length) return standardStrings[sid];
  const index = sid - standardStrings.length;
  if (!valid(index, strings.count)) return undefined;
  const name = strings.get(index);
  check(name.length <= 255, 'oversized CFF name');
  return String.fromCharCode(...name);
}

export function readCff(bytes: Uint8Array): FontProgram {
  if (bytes[0] !== 1) return unsupported('CFF version');
  check(bytes[2]! >= 4, 'bad CFF header');
  const input = at(bytes, bytes[2]!);
  readIndex(input); // Name INDEX
  const top = dictionary(readIndex(input).get(0));
  if ((top.get(1206)?.[0] ?? 2) !== 2) unsupported('CFF CharstringType');
  if (top.has(1220)) unsupported('synthetic CFF');
  const strings = readIndex(input);
  const global = readIndex(input).subr;
  const chars = readIndex(at(bytes, top.get(17)?.[0] ?? -1));
  const glyphCount = chars.count;
  check(glyphCount, 'empty CharStrings');
  const cid = top.has(1230);
  const fd = cid ? fontDictionaries(bytes, top, glyphCount) : undefined;
  const common = cid ? {} : privateData(bytes, top);
  const transform = top.get(1207);
  let ids: Uint16Array | undefined;
  let codes: Uint16Array | undefined;
  let cids: Map<number, number> | undefined;
  const identifiers = () => ids ??= charset(bytes, top.get(15)?.[0] ?? 0, glyphCount);
  const font: FontProgram = program({
    kind: 'cff', glyphCount, matrix: transform ? matrix(transform) : defaultMatrix,
    nameOf: gid => cid ? undefined : glyphName(strings, identifiers()[gid]!),
    byCid: cid ? (id: number) => {
      if (!cids) {
        cids = new Map();
        identifiers().forEach((key, i) => { if (!cids!.has(key)) cids!.set(key, i); });
      }
      return cids.get(id) ?? 0;
    } : undefined,
    builtIn(code) {
      if (cid) return 0;
      codes ??= encoding(bytes, top.get(16)?.[0] ?? 0, identifiers());
      return codes[code]!;
    },
    read: charStrings(gid => ({ ...fd?.(gid) ?? common, bytes: chars.get(gid), global }),
      name => font.byName(name)),
  });
  return font;
}
