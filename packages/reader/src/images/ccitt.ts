export interface CcittOptions {
  k?: number;
  endOfLine?: boolean;
  encodedByteAlign?: boolean;
  columns?: number;
  rows?: number;
  endOfBlock?: boolean;
  blackIs1?: boolean;
  damagedRowsBeforeError?: number;
}

function fail(reason: string): never {
  throw new Error('CCITT: ' + reason);
}

// T.4 tables 1 and 2, in run-length order. A lookup returns length and value together.
const extended = '00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111';

function lookup(codes: string, bits: number, value: (i: number) => number): Uint16Array {
  const table = new Uint16Array(1 << bits);
  codes.trim().split(/\s+/).forEach((code, i) => {
    const count = 1 << (bits - code.length);
    const start = parseInt(code, 2) * count;
    table.fill(value(i) * 16 + code.length, start, start + count);
  });
  return table;
}

function runs(codes: string): Uint16Array {
  return lookup(codes + ' ' + extended, 13, i => i < 64 ? i : (i - 63) * 64);
}

const white = runs(`
  00110101 000111 0111 1000 1011 1100 1110 1111
  10011 10100 00111 01000 001000 000011 110100 110101
  101010 101011 0100111 0001100 0001000 0010111 0000011 0000100
  0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010
  00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000
  00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010
  00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000
  01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100
  11011 10010 010111 0110111 00110110 00110111 01100100 01100101
  01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101
  011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001
  010011010 011000 010011011
`);
const black = runs(`
  0000110111 010 11 10 011 0011 0010 00011
  000101 000100 0000100 0000101 0000111 00000100 00000111 000011000
  0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000
  00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001
  000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111
  000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111
  000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111
  000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111
  0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100
  0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100
  0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010
  0000001011011 0000001100100 0000001100101
`);

// T.4 table 3. Vertical offsets -3 through +3, horizontal, pass, extension.
const modes = lookup('0000010 000010 010 1 011 000011 0000011 001 0001 0000001', 7, i => i);

class Bits {
  pos = 0;
  readonly end: number;

  constructor(private readonly bytes: Uint8Array) {
    this.end = bytes.length * 8;
  }

  peek(n: number): number {
    const i = Math.floor(this.pos / 8);
    const word = (this.bytes[i]! << 16) | (this.bytes[i + 1]! << 8) | (this.bytes[i + 2]! | 0);
    return (word >>> (24 - (this.pos & 7) - n)) & ((1 << n) - 1);
  }

  code(table: Uint16Array, n: number): number {
    const entry = table[this.peek(n)]!;
    if (!entry && n === 13 && this.peek(12) === 15) fail('uncompressed mode not supported');
    if (!entry || (this.pos += entry & 15) > this.end) fail('invalid or truncated code');
    return entry >>> 4;
  }

  run(ink: boolean, limit: number): number {
    let sum = 0;
    let part;
    do {
      part = this.code(ink ? black : white, 13);
      sum += part;
      if (sum > limit) fail('run exceeds row');
    } while (part >= 64);
    return sum;
  }

  eol(): boolean {
    const start = this.pos;
    while (this.pos + 12 <= this.end && this.peek(12) === 0) this.pos++;
    if (this.pos + 12 <= this.end && this.peek(12) === 1) {
      this.pos += 12;
      return true;
    }
    this.pos = start;
    return false;
  }

  padding(): boolean {
    return this.end - this.pos < 8 && this.peek(8) === 0;
  }

  boundary(align: boolean, group4: boolean): boolean {
    if (!align || !(this.pos & 7)) return this.eol();
    const aligned = Math.ceil(this.pos / 8) * 8;
    // T.4 fill may align the end of the EOL instead of its start.
    if (!group4 && this.eol() && (!(this.pos & 7) || this.padding())) return true;
    this.pos = aligned;
    return this.eol();
  }

  recover(from: number): boolean {
    this.pos = from;
    while (this.pos + 12 <= this.end && this.peek(12) !== 1) this.pos++;
    return this.pos + 12 <= this.end;
  }
}

function paint(row: Uint8Array, start: number, end: number): void {
  while (start < end && (start & 7)) {
    row[start >> 3]! |= 128 >> (start & 7);
    start++;
  }
  if (start + 8 <= end) {
    row.fill(255, start >> 3, end >> 3);
    start = end & ~7;
  }
  if (start < end) row[start >> 3]! |= 255 << (8 - (end - start));
}

function change(row: Uint8Array, x: number, width: number): number {
  if (x >= width) return width;
  const mask = row[x >> 3]! & (128 >> (x & 7)) ? 255 : 0;
  let i = x >> 3;
  let diff = (row[i]! ^ mask) & (255 >> (x & 7));
  while (!diff && ++i < row.length) diff = row[i]! ^ mask;
  return diff ? Math.min(width, i * 8 + Math.clz32(diff) - 24) : width;
}

function line(bits: Bits, row: Uint8Array, ref: Uint8Array, width: number, oneD: boolean): void {
  let x = 0;
  let ink = false;
  let first = true;
  while (x < width) {
    const mode = oneD ? 7 : bits.code(modes, 7);
    if (mode === 9) fail('extension mode not supported');
    if (mode === 7) {
      const middle = x + bits.run(ink, width - x);
      const end = oneD && middle === width ? width : middle + bits.run(!ink, width - middle);
      if (end === x) fail('empty pair of runs');
      if (ink) paint(row, x, middle);
      else paint(row, middle, end);
      x = end;
    } else {
      // T.6 §2.2. The initial a0 is just to the left of the first pixel.
      let b = first ? 0 : change(ref, x, width);
      if (b < width && !!(ref[b >> 3]! & (128 >> (b & 7))) === ink) b = change(ref, b, width);
      const end = mode === 8 ? change(ref, b, width) : b + mode - 3;
      if (end < x || (!first && end === x) || end > width) fail('invalid change position');
      if (ink) paint(row, x, end);
      x = end;
      if (mode !== 8) ink = !ink;
    }
    first = false;
  }
}

function decode(bytes: Uint8Array, options: CcittOptions, mmr: boolean) {
  const { columns = 1728, rows = 0, k = 0, endOfBlock = true, damagedRowsBeforeError = 0 } = options;
  const maxPixels = k < 0 ? 200_000_000 : 100_000_000;
  if (![columns, rows, k, damagedRowsBeforeError].every(Number.isSafeInteger) ||
      columns <= 0 || columns > 100_000_000 || rows < 0 || rows * columns > maxPixels ||
      damagedRowsBeforeError < 0) fail('invalid options or picture size');

  const stride = Math.ceil(columns / 8);
  const limit = Math.floor(maxPixels / columns);
  const bits = new Bits(bytes);
  let output = new Uint8Array(0);
  let ref: Uint8Array = new Uint8Array(stride);
  let count = 0;
  let damaged = 0;
  let previousDamaged = false;
  while ((endOfBlock || !rows || count < rows) && bits.pos < bits.end) {
    const start = bits.pos;
    const eol = bits.boundary(!!options.encodedByteAlign, k < 0);
    if (bits.padding()) break;
    const content = bits.pos;
    if (eol && bits.eol()) {
      if (k < 0 || bits.padding() || bits.eol()) break;
      bits.pos = content;
    }
    if (k < 0 && eol && !options.endOfLine) fail('incomplete EOFB');
    if (count >= limit) fail('picture too large');
    if (output.length < (count + 1) * stride) {
      const next = new Uint8Array(Math.min(limit * stride, Math.max(stride, 4096, output.length * 2)));
      next.set(output);
      output = next;
    }
    const row = output.subarray(count * stride, (count + 1) * stride);
    try {
      if (!eol && options.endOfLine) fail('missing EOL');
      const oneD = k === 0 || (k > 0 && bits.peek(1) === 1);
      if (k > 0) {
        bits.pos++;
        if (eol && oneD && bits.eol()) break;
      }
      line(bits, row, ref, columns, oneD);
      previousDamaged = false;
    } catch (error) {
      if (k < 0 || !options.endOfLine || ++damaged > damagedRowsBeforeError ||
          (error instanceof Error && error.message.includes('not supported'))) throw error;
      // ISO 32000-1 table 11: only an undamaged row can be used as a substitute.
      if (previousDamaged) row.fill(0);
      else row.set(ref);
      previousDamaged = true;
      if (!bits.recover(Math.max(start + 1, content))) bits.pos = bits.end;
    }
    ref = row;
    count++;
  }
  if (mmr && count !== rows) fail('missing MMR rows');
  const data = output.slice(0, count * stride);
  if (!options.blackIs1) {
    for (let i = 0; i < data.length; i++) data[i]! ^= 255;
  }
  return { data, bits };
}

/** MSB first, with each scanline padded to a whole byte. */
export function decodeCcitt(data: Uint8Array, options: CcittOptions = {}): Uint8Array {
  return decode(data, options, false).data;
}

/** T.88 §6.2.6. Halftone planes are separated by EOFB and byte padding. */
export function decodeMmr(bytes: Uint8Array, columns: number, rows: number, plane: boolean) {
  const { data, bits } = decode(bytes, { k: -1, columns, rows, endOfBlock: false, blackIs1: true }, true);
  if (plane && !(bits.eol() && bits.eol())) fail('missing plane EOFB');
  return { data, consumed: Math.ceil(bits.pos / 8) };
}
