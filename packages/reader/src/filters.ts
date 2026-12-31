/** The filters that turn a stream's stored bytes back into its data (ISO 32000-2, 7.4), except the picture formats. */
import { inflateZlib } from './inflate.js';
import { Dict, Name, Stream, type PdfValue } from './objects.js';

const PICTURES = new Set(['DCTDecode', 'DCT', 'JPXDecode', 'CCITTFaxDecode', 'CCF', 'JBIG2Decode']);
/** No stream of a real page is larger; a bomb ends here. */
export const LARGEST = 1 << 29;

export interface Unfiltered {
  bytes: Uint8Array;
  /** Set when a picture format is left to decode, always the last filter. */
  picture?: { filter: string; parms: Dict | undefined };
  /** True when packed data was cut off or damaged: the bytes are what came before that. */
  damaged?: boolean;
}

export function unfilter({ dict, raw }: Stream): Unfiltered {
  const filters = list(dict.get('Filter'), dict, 'Filter');
  const parms = list(dict.get('DecodeParms'), dict, 'DecodeParms');
  let bytes = raw;
  const result: Unfiltered = { bytes };
  const damaged = (): void => {
    result.damaged = true;
  };
  for (let i = 0; i < filters.length; i++) {
    const filter = filters[i] instanceof Name ? (filters[i] as Name).name : '';
    const parm = parms[i] instanceof Dict ? (parms[i] as Dict) : undefined;
    if (PICTURES.has(filter)) return { ...result, bytes, picture: { filter, parms: parm } };
    bytes = apply(filter, bytes, parm, damaged);
  }
  return { ...result, bytes };
}

function list(value: PdfValue, dict: Dict, key: string): PdfValue[] {
  if (value === null) return [];
  return Array.isArray(value) ? (dict.array(key) ?? value) : [value];
}

function apply(filter: string, bytes: Uint8Array, parms: Dict | undefined, damaged: () => void): Uint8Array {
  switch (filter) {
    case 'FlateDecode': case 'Fl':
      return unpredict(inflateZlib(bytes, damaged), parms);
    case 'LZWDecode': case 'LZW':
      return unpredict(lzw(bytes, parms?.number('EarlyChange') ?? 1, damaged), parms);
    case 'ASCII85Decode': case 'A85':
      return ascii85(bytes);
    case 'ASCIIHexDecode': case 'AHx':
      return asciiHex(bytes);
    case 'RunLengthDecode': case 'RL':
      return runLength(bytes);
    case 'Crypt':
      return bytes;
    default:
      throw new Error(`filters: ${filter || 'a filter without a name'} is not supported`);
  }
}

export function lzw(bytes: Uint8Array, early: number, damaged?: () => void): Uint8Array {
  const out = new Growing(bytes.length * 4);
  const prefix = new Uint16Array(4096);
  const last = new Uint8Array(4096);
  const length = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) (last[i] = i), (length[i] = 1);
  let next = 258;
  let width = 9;
  let before = -1;
  let held = 0;
  let bits = 0;
  for (let at = 0; at < bytes.length;) {
    while (bits < width && at < bytes.length) (held = ((held << 8) | bytes[at++]!) >>> 0), (bits += 8);
    if (bits < width) break;
    const code = (held >>> (bits - width)) & ((1 << width) - 1);
    bits -= width;
    held &= (1 << bits) - 1;
    if (code === 257) break;
    if (code === 256) {
      next = 258;
      width = 9;
      before = -1;
      continue;
    }
    if (code > next || (code === next && before < 0)) {
      damaged?.();
      break;
    }
    const known = code < next ? code : before;
    const size = length[known]! + (code < next ? 0 : 1);
    const target = out.room(size);
    let i = target + size - 1;
    if (code === next) i--;
    let walk = known;
    for (; i >= target; i--) {
      out.bytes[i] = last[walk]!;
      walk = prefix[walk]!;
    }
    if (code === next) out.bytes[target + size - 1] = out.bytes[target]!;
    if (before >= 0 && next < 4096) {
      prefix[next] = before;
      last[next] = out.bytes[target]!;
      length[next] = length[before]! + 1;
      next++;
      if (next + early >= 1 << width && width < 12) width++;
    }
    before = code;
  }
  return out.done();
}

export function ascii85(bytes: Uint8Array): Uint8Array {
  const out = new Growing(Math.ceil(bytes.length * 0.8) + 4);
  let group = 0;
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (byte === 126) break;
    if (byte === 122 && count === 0) {
      out.room(4);
      continue;
    }
    if (byte < 33 || byte > 117) continue;
    group = group * 85 + byte - 33;
    if (++count === 5) {
      out.push(group / 0x1000000, group >>> 16, group >>> 8, group);
      group = count = 0;
    }
  }
  if (count > 1) {
    for (let i = count; i < 5; i++) group = group * 85 + 84;
    const tail = [group / 0x1000000, group >>> 16, group >>> 8].slice(0, count - 1);
    out.push(...tail);
  }
  return out.done();
}

export function asciiHex(bytes: Uint8Array): Uint8Array {
  const out = new Growing(bytes.length >> 1);
  let half = -1;
  for (const byte of bytes) {
    if (byte === 62) break;
    const digit = parseInt(String.fromCharCode(byte), 16);
    if (Number.isNaN(digit)) continue;
    if (half < 0) half = digit;
    else {
      out.push(half * 16 + digit);
      half = -1;
    }
  }
  if (half >= 0) out.push(half * 16);
  return out.done();
}

export function runLength(bytes: Uint8Array): Uint8Array {
  const out = new Growing(bytes.length * 2);
  for (let at = 0; at < bytes.length;) {
    const count = bytes[at++]!;
    if (count === 128) break;
    if (count < 128) {
      const part = bytes.subarray(at, at + count + 1);
      const from = out.room(part.length);
      out.bytes.set(part, from);
      at += count + 1;
    } else if (at < bytes.length) {
      const size = 257 - count;
      const from = out.room(size);
      out.bytes.fill(bytes[at++]!, from, from + size);
    }
  }
  return out.done();
}

/** Undoes the prediction of rows (7.4.4.4): TIFF's or PNG's. */
function unpredict(bytes: Uint8Array, parms: Dict | undefined): Uint8Array {
  const predictor = parms?.number('Predictor') ?? 1;
  if (!parms || predictor <= 1) return bytes;
  const colors = clamp(parms.number('Colors') ?? 1, 1, 64);
  const bits = clamp(parms.number('BitsPerComponent') ?? 8, 1, 16);
  const columns = clamp(parms.number('Columns') ?? 1, 1, 1 << 24);
  const pixel = Math.ceil(colors * bits / 8);
  const row = Math.ceil(colors * bits * columns / 8);
  return predictor === 2 ? tiff(bytes, row, colors, bits, columns) : png(bytes, row, pixel);
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, Math.trunc(value) || low));

function png(bytes: Uint8Array, row: number, pixel: number): Uint8Array {
  const rows = Math.ceil(bytes.length / (row + 1));
  const out = new Uint8Array(bytes.length - rows);
  let written = 0;
  for (let y = 0; y < rows; y++) {
    const from = y * (row + 1);
    const type = bytes[from]!;
    const size = Math.min(row, bytes.length - from - 1);
    const to = y * row;
    const above = to - row;
    for (let x = 0; x < size; x++) {
      const value = bytes[from + 1 + x]!;
      const left = x >= pixel ? out[to + x - pixel]! : 0;
      const up = y ? out[above + x]! : 0;
      let guess = 0;
      if (type === 1) guess = left;
      else if (type === 2) guess = up;
      else if (type === 3) guess = (left + up) >> 1;
      else if (type === 4) {
        const corner = y && x >= pixel ? out[above + x - pixel]! : 0;
        const p = left + up - corner;
        const a = Math.abs(p - left);
        const b = Math.abs(p - up);
        const c = Math.abs(p - corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[to + x] = value + guess;
    }
    written = to + size;
  }
  return out.subarray(0, written);
}

function tiff(bytes: Uint8Array, row: number, colors: number, bits: number, columns: number): Uint8Array {
  const out = bytes.slice();
  for (let from = 0; from < out.length; from += row) {
    const end = Math.min(out.length, from + row);
    if (bits === 8) for (let i = from + colors; i < end; i++) out[i] = out[i]! + out[i - colors]!;
    else if (bits === 16) {
      for (let i = from + colors * 2; i + 1 < end; i += 2) {
        const sum = ((out[i]! << 8) | out[i + 1]!) + ((out[i - colors * 2]! << 8) | out[i - colors * 2 + 1]!);
        out[i] = sum >> 8;
        out[i + 1] = sum;
      }
    } else {
      const before = new Uint8Array(colors);
      const mask = (1 << bits) - 1;
      for (let i = 0; i < columns * colors; i++) {
        const at = from + ((i * bits) >> 3);
        if (at >= end) break;
        const shift = 8 - bits - ((i * bits) & 7);
        const value = (((out[at]! >> shift) & mask) + before[i % colors]!) & mask;
        before[i % colors] = value;
        out[at] = (out[at]! & ~(mask << shift)) | (value << shift);
      }
    }
  }
  return out;
}

/** Bytes whose number isn't known beforehand. */
class Growing {
  bytes: Uint8Array;
  private size = 0;
  constructor(expected: number) {
    this.bytes = new Uint8Array(Math.max(64, Math.min(expected, LARGEST)));
  }
  /** Makes room and says where it begins. */
  room(count: number): number {
    const from = this.size;
    this.size += count;
    if (this.size > LARGEST) throw new Error('filters: a stream is larger than any page needs');
    if (this.size > this.bytes.length) {
      const larger = new Uint8Array(Math.max(this.size, this.bytes.length * 2));
      larger.set(this.bytes);
      this.bytes = larger;
    }
    return from;
  }
  push(...values: number[]): void {
    const from = this.room(values.length);
    for (let i = 0; i < values.length; i++) this.bytes[from + i] = values[i]!;
  }
  done(): Uint8Array {
    return this.bytes.subarray(0, this.size);
  }
}
