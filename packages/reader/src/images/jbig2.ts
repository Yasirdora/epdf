import { decodeMmr } from './ccitt.js';

export interface Bilevel {
  width: number;
  height: number;
  /** Packed MSB first, one for black, with byte-aligned rows. */
  data: Uint8Array;
}

function fail(reason: string): never {
  throw new Error('JBIG2: ' + reason);
}

const maxPixels = 100_000_000;
const maxSymbols = 1_000_000;

function area(w: number, h: number): number {
  if (!(w > 0 && h > 0 && w * h <= maxPixels)) fail('invalid bitmap size');
  return w * h;
}

// Bound cumulative work as well as individual sizes. A single symbol can be reused many times.
class Budget {
  private pixels = 800_000_000;
  private bytes = 512 * 1024 * 1024;

  charge(pixels: number, bytes = 0): void {
    this.pixels -= pixels;
    this.bytes -= bytes;
    if (this.pixels < 0 || this.bytes < 0) fail('page resource limit exceeded');
  }
}

class Reader {
  pos = 0;
  private bit = 0;

  constructor(readonly data: Uint8Array) {}

  byte(): number {
    if (this.pos >= this.data.length) fail('truncated segment');
    return this.data[this.pos++]!;
  }

  u16(): number {
    return this.byte() * 256 + this.byte();
  }

  u32(): number {
    return this.u16() * 65536 + this.u16();
  }

  bits(n: number): number {
    let value = 0;
    while (n > 0) {
      if (this.pos >= this.data.length) fail('truncated Huffman stream');
      const take = Math.min(n, 8 - this.bit);
      this.bit += take;
      const part = (this.data[this.pos]! >> (8 - this.bit)) & ((1 << take) - 1);
      value = value * (1 << take) + part;
      if (this.bit === 8) this.align();
      n -= take;
    }
    return value;
  }

  align(): void {
    if (this.bit) this.pos++;
    this.bit = 0;
  }

  take(n: number): Uint8Array {
    if (n < 0 || n > this.data.length - this.pos) fail('invalid data length');
    this.pos += n;
    return this.data.subarray(this.pos - n, this.pos);
  }

  rest(): Uint8Array {
    return this.data.subarray(this.pos);
  }

  offsets(n: number): number[] {
    return Array.from(this.take(n * 2), v => (v << 24) >> 24);
  }
}

// T.88 table E.1. The low bit of a context holds its MPS, the upper bits the state.
const qe = [
  0x5601, 0x3401, 0x1801, 0x0ac1, 0x0521, 0x0221, 0x5601, 0x5401,
  0x4801, 0x3801, 0x3001, 0x2401, 0x1c01, 0x1601, 0x5601, 0x5401,
  0x5101, 0x4801, 0x3801, 0x3401, 0x3001, 0x2801, 0x2401, 0x2201,
  0x1c01, 0x1801, 0x1601, 0x1401, 0x1201, 0x1101, 0x0ac1, 0x09c1,
  0x08a1, 0x0521, 0x0441, 0x02a1, 0x0221, 0x0141, 0x0111, 0x0085,
  0x0049, 0x0025, 0x0015, 0x0009, 0x0005, 0x0001, 0x5601,
];
const nextLps = [
  1, 6, 9, 12, 29, 33, 6, 14, 14, 14, 17, 18, 20, 21, 14, 14,
  15, 16, 17, 18, 19, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
  30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 46,
];
const nextMps = qe.map((_, i) => i === 5 ? 38 : i === 13 ? 29 : i >= 45 ? i : i + 1);

class Arithmetic {
  private a = 0x8000;
  private c: number;
  private left = 0;
  private pos = 0;

  constructor(private readonly data: Uint8Array) {
    if (!data.length) fail('missing arithmetic data');
    this.c = data[0]! << 16;
    this.fill();
    this.c <<= 7;
    this.left -= 7;
  }

  private fill(): void {
    const stuffed = this.data[this.pos] === 255;
    const next = this.data[this.pos + 1];
    if (next === undefined || (stuffed && next > 0x8f)) {
      // T.88 E.3. BYTEIN supplies ones without advancing past a marker.
      this.c += 0xff00;
      this.left = 8;
    } else {
      this.pos++;
      this.left = stuffed ? 7 : 8;
      this.c += next << (16 - this.left);
    }
  }

  read(states: Uint8Array, index: number): number {
    const state = states[index]!;
    const i = state >> 1;
    const mps = state & 1;
    const q = qe[i]!;
    this.a -= q;
    const lower = (this.c >>> 16) < q;
    const exchange = this.a < q;
    if (lower) this.a = q;
    else {
      this.c -= q << 16;
      if (this.a >= 0x8000) return mps;
    }
    const lps = lower !== exchange;
    const flip = i === 0 || i === 6 || i === 14;
    states[index] = lps ? nextLps[i]! * 2 + (mps ^ +flip) : nextMps[i]! * 2 + mps;
    do {
      if (!this.left) this.fill();
      this.left--;
      this.a <<= 1;
      this.c <<= 1;
    } while (this.a < 0x8000);
    return mps ^ +lps;
  }

  integer(states: Uint8Array): number | null {
    let prev = 1;
    const bit = () => {
      const value = this.read(states, prev);
      prev = (prev & 256) | ((prev * 2 + value) & 511);
      return value;
    };
    const sign = bit();
    let group = 0;
    while (group < 5 && bit()) group++;
    let magnitude = 0;
    for (let n = [2, 4, 6, 8, 12, 32][group]!; n; n--) magnitude = magnitude * 2 + bit();
    magnitude += [0, 4, 20, 84, 340, 4436][group]!;
    if (sign && !magnitude) return null; // Negative zero is OOB (table A.1).
    return sign ? -magnitude : magnitude;
  }

  id(states: Uint8Array, length: number): number {
    let prev = 1;
    for (let i = 0; i < length; i++) prev = prev * 2 + this.read(states, prev);
    return prev - (1 << length);
  }
}

type Entry = [prefix: number, extra: number, base: number | null];

class Huffman {
  private readonly levels: Entry[][] = [];

  constructor(entries: Entry[]) {
    // B.3 assigns codes of each length in table order. Subtracting each level's
    // population while reading avoids storing even very long prefixes as integers.
    for (const entry of entries) {
      if (entry[0]) (this.levels[entry[0]] ??= []).push(entry);
    }
    let slots = 1;
    for (let n = 1; n < this.levels.length; n++) {
      slots = slots * 2 - (this.levels[n]?.length ?? 0);
      if (slots < 0) fail('oversubscribed Huffman table');
    }
  }

  read(input: Reader): number | null {
    let code = 0;
    for (let n = 1; n < this.levels.length; n++) {
      code = code * 2 + input.bits(1);
      const level = this.levels[n];
      if (!level) continue;
      if (code < level.length) {
        const [, extra, base] = level[code]!;
        if (base === null) return null;
        return base + (extra < 0 ? -input.bits(-extra) : input.bits(extra));
      }
      code -= level.length;
    }
    return fail('invalid Huffman prefix');
  }
}

// Tables B.1–B.15. Negative extra lengths denote the lower escape range.
const standard = [
  [],
  [[1,4,0],[2,8,16],[3,16,272],[3,32,65808]],
  [[1,0,0],[2,0,1],[3,0,2],[4,3,3],[5,6,11],[6,32,75],[6,0,null]],
  [[8,8,-256],[1,0,0],[2,0,1],[3,0,2],[4,3,3],[5,6,11],[8,-32,-257],[7,32,75],[6,0,null]],
  [[1,0,1],[2,0,2],[3,0,3],[4,3,4],[5,6,12],[5,32,76]],
  [[7,8,-255],[1,0,1],[2,0,2],[3,0,3],[4,3,4],[5,6,12],[7,-32,-256],[6,32,76]],
  [
    [5,10,-2048],[4,9,-1024],[4,8,-512],[4,7,-256],[5,6,-128],[5,5,-64],[4,5,-32],
    [2,7,0],[3,7,128],[3,8,256],[4,9,512],[4,10,1024],[6,-32,-2049],[6,32,2048],
  ],
  [
    [4,9,-1024],[3,8,-512],[4,7,-256],[5,6,-128],[5,5,-64],[4,5,-32],[4,5,0],
    [5,5,32],[5,6,64],[4,7,128],[3,8,256],[3,9,512],[3,10,1024],[5,-32,-1025],[5,32,2048],
  ],
  [
    [8,3,-15],[9,1,-7],[8,1,-5],[9,0,-3],[7,0,-2],[4,0,-1],[2,1,0],[5,0,2],[6,0,3],
    [3,4,4],[6,1,20],[4,4,22],[4,5,38],[5,6,70],[5,7,134],[6,7,262],[7,8,390],
    [6,10,646],[9,-32,-16],[9,32,1670],[2,0,null],
  ],
  [
    [8,4,-31],[9,2,-15],[8,2,-11],[9,1,-7],[7,1,-5],[4,1,-3],[3,1,-1],[3,1,1],
    [5,1,3],[6,1,5],[3,5,7],[6,2,39],[4,5,43],[4,6,75],[5,7,139],[5,8,267],
    [6,8,523],[7,9,779],[6,11,1291],[9,-32,-32],[9,32,3339],[2,0,null],
  ],
  [
    [7,4,-21],[8,0,-5],[7,0,-4],[5,0,-3],[2,2,-2],[5,0,2],[6,0,3],[7,0,4],[8,0,5],
    [2,6,6],[5,5,70],[6,5,102],[6,6,134],[6,7,198],[6,8,326],[6,9,582],[6,10,1094],
    [7,11,2118],[8,-32,-22],[8,32,4166],[2,0,null],
  ],
  [
    [1,0,1],[2,1,2],[4,0,4],[4,1,5],[5,1,7],[5,2,9],[6,2,13],
    [7,2,17],[7,3,21],[7,4,29],[7,5,45],[7,6,77],[7,32,141],
  ],
  [
    [1,0,1],[2,0,2],[3,1,3],[5,0,5],[5,1,6],[6,1,8],[7,0,10],
    [7,1,11],[7,2,13],[7,3,17],[7,4,25],[8,5,41],[8,32,73],
  ],
  [
    [1,0,1],[3,0,2],[4,0,3],[5,0,4],[4,1,5],[3,3,7],[6,1,15],
    [6,2,17],[6,3,21],[6,4,29],[6,5,45],[7,6,77],[7,32,141],
  ],
  [[3,0,-2],[3,0,-1],[1,0,0],[3,0,1],[3,0,2]],
  [
    [7,4,-24],[6,2,-8],[5,1,-4],[4,0,-2],[3,0,-1],[1,0,0],[3,0,1],
    [4,0,2],[5,1,3],[6,2,5],[7,4,9],[7,-32,-25],[7,32,25],
  ],
].map(entries => new Huffman(entries as Entry[]));

function customTable(input: Reader, budget: Budget): Huffman {
  const flags = input.byte();
  const prefix = 1 + ((flags >> 1) & 7);
  const range = 1 + ((flags >> 4) & 7);
  const low = input.u32() | 0;
  const high = input.u32() | 0;
  if (low >= high) fail('invalid table limits');
  const entries: Entry[] = [];
  for (let base = low; base < high;) {
    const length = input.bits(prefix);
    const extra = input.bits(range);
    if (extra > 32 || entries.length >= 65536) fail('invalid table range');
    budget.charge(0, 128);
    entries.push([length, extra, base]);
    base += 2 ** extra;
  }
  entries.push([input.bits(prefix), -32, low - 1], [input.bits(prefix), 32, high]);
  if (flags & 1) entries.push([input.bits(prefix), 0, null]);
  return new Huffman(entries);
}

function symbolCodes(input: Reader, count: number): Huffman {
  const runs = new Huffman(Array.from({ length: 35 }, (_, i) => [input.bits(4), 0, i]));
  const entries: Entry[] = [];
  while (entries.length < count) {
    const code = runs.read(input)!;
    let length = code;
    let repeat = 1;
    if (code >= 32) {
      length = code === 32 ? entries[entries.length - 1]?.[0] ?? fail('invalid code repeat') : 0;
      repeat = code === 34 ? 11 + input.bits(7) : 3 + input.bits(code - 30);
    }
    if (entries.length + repeat > count) fail('too many symbol codes');
    while (repeat--) entries.push([length, 0, entries.length]);
  }
  input.align();
  return new Huffman(entries);
}

class Bitmap implements Bilevel {
  readonly stride: number;
  data: Uint8Array;

  constructor(readonly budget: Budget, readonly width: number, public height: number,
    private readonly black = false, data?: Uint8Array) {
    this.stride = Math.ceil(width / 8);
    const size = this.stride * height;
    budget.charge(area(width, height), size + 256);
    this.data = data ?? new Uint8Array(size);
    if (black) this.fill(0);
  }

  private fill(start: number): void {
    this.data.fill(255, start * this.stride, this.height * this.stride);
    if (this.width & 7) {
      const mask = 255 << (8 - (this.width & 7));
      for (let y = start; y < this.height; y++) this.data[(y + 1) * this.stride - 1] = mask;
    }
  }

  grow(height: number): void {
    if (height <= this.height) return;
    area(this.width, height);
    const size = this.stride * height;
    this.budget.charge((height - this.height) * this.width);
    if (size > this.data.length) {
      const capacity = Math.min(Math.floor(maxPixels / this.width) * this.stride,
        Math.max(size, this.data.length * 2));
      this.budget.charge(0, capacity);
      const expanded = new Uint8Array(capacity);
      expanded.set(this.data);
      this.data = expanded;
    }
    const start = this.height;
    this.height = height;
    if (this.black) this.fill(start);
  }

  get(x: number, y: number): number {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return 0;
    return (this.data[y * this.stride + (x >> 3)]! >> (7 - (x & 7))) & 1;
  }

  set(x: number, y: number): void {
    this.data[y * this.stride + (x >> 3)]! |= 128 >> (x & 7);
  }

  draw(src: Bitmap, left: number, top: number, op: number): void {
    if (op > 4) fail('combination operator not supported');
    const x0 = Math.max(0, left);
    const y0 = Math.max(0, top);
    const x1 = Math.min(this.width, left + src.width);
    const y1 = Math.min(this.height, top + src.height);
    if (x1 <= x0 || y1 <= y0) return;
    this.budget.charge((x1 - x0) * (y1 - y0));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const a = this.get(x, y);
        const b = src.get(x - left, y - top);
        const value = op === 0 ? a | b : op === 1 ? a & b : op === 2 ? a ^ b : op === 3 ? 1 ^ a ^ b : b;
        if (value !== a) this.data[y * this.stride + (x >> 3)]! ^= 128 >> (x & 7);
      }
    }
  }

  crop(x: number, y: number, w: number, h: number): Bitmap {
    const part = new Bitmap(this.budget, w, h);
    part.draw(this, -x, -y, 4);
    return part;
  }
}

function mmr(input: Reader, budget: Budget, w: number, h: number, plane = false): Bitmap {
  area(w, h);
  try {
    const { data, consumed } = decodeMmr(input.rest(), w, h, plane);
    input.take(consumed);
    return new Bitmap(budget, w, h, false, data);
  } catch (error) {
    return fail('MMR decoding failed: ' + String(error));
  }
}

function genericStates(template: number, previous?: Uint8Array): Uint8Array {
  const size = 1 << [16, 13, 10, 10][template]!;
  if (previous && previous.length !== size) fail('incompatible bitmap contexts');
  return previous?.slice() ?? new Uint8Array(size);
}

function checkAdaptive(at: number[]): void {
  for (let i = 0; i < at.length; i += 2) {
    if (at[i + 1]! > 0 || (!at[i + 1] && at[i]! >= 0)) fail('noncausal adaptive pixel');
  }
}

// T.88 figures 3–6. Keep the fixed part of each earlier row in a sliding window.
// The AT bits occupy their nominal positions even when their coordinates move.
function generic(out: Bitmap, mq: Arithmetic, states: Uint8Array, template: number,
  at: number[], typical = false, skip?: Bitmap): Bitmap {
  checkAdaptive(at);
  const sltp = [0x9b25, 0x795, 0xe5, 0x195][template]!;
  const priorMask = template === 2 ? 15 : 31;
  const currentMask = [15, 7, 3, 15][template]!;
  const reach = template < 2 ? 2 : 1;
  let copy = 0;
  for (let y = 0; y < out.height; y++) {
    if (typical) copy ^= mq.read(states, sltp);
    if (copy) {
      const start = y * out.stride;
      if (y) out.data.copyWithin(start, start - out.stride, start);
      continue;
    }
    let current = 0;
    let prior = 0;
    let above = 0;
    for (let x = 0; x < reach; x++) {
      prior = prior * 2 + out.get(x, y - 1);
      above = above * 2 + out.get(x, y - 2);
    }
    for (let x = 0; x < out.width; x++) {
      prior = ((prior << 1) | out.get(x + reach, y - 1)) & priorMask;
      above = ((above << 1) | out.get(x + reach, y - 2)) & 15;
      let bit = 0;
      if (!skip?.get(x, y)) {
        const a = out.get(x + at[0]!, y + at[1]!);
        let context: number;
        switch (template) {
          case 0:
            context = (out.get(x + at[6]!, y + at[7]!) << 15) | (((above >> 1) & 7) << 12) |
              (out.get(x + at[4]!, y + at[5]!) << 11) | (out.get(x + at[2]!, y + at[3]!) << 10) |
              (prior << 5) | (a << 4);
            break;
          case 1: context = (above << 9) | (prior << 4) | (a << 3); break;
          case 2: context = ((above & 7) << 7) | (prior << 3) | (a << 2); break;
          default: context = (prior << 5) | (a << 4);
        }
        bit = mq.read(states, context | current);
        if (bit) out.set(x, y);
      }
      current = ((current << 1) | bit) & currentMask;
    }
  }
  return out;
}

function predicted(ref: Bitmap, x: number, y: number): number | undefined {
  const center = ref.get(x, y);
  for (let j = y - 1; j <= y + 1; j++) {
    for (let i = x - 1; i <= x + 1; i++) {
      if (ref.get(i, j) !== center) return undefined;
    }
  }
  return center;
}

// T.88 figures 12–16. An empty AT list selects the ten-pixel template.
function refine(out: Bitmap, ref: Bitmap, dx: number, dy: number, mq: Arithmetic,
  states: Uint8Array, at: number[], typical = false): Bitmap {
  if (at.length) checkAdaptive(at.slice(0, 2));
  let predict = 0;
  for (let y = 0; y < out.height; y++) {
    if (typical) predict ^= mq.read(states, at.length ? 0x10 : 0x08);
    for (let x = 0; x < out.width; x++) {
      const u = x - dx;
      const v = y - dy;
      let bit = predict ? predicted(ref, u, v) : undefined;
      if (bit === undefined) {
        const first = at.length ? out.get(x + at[0]!, y + at[1]!) : out.get(x - 1, y - 1);
        const target = (first << 3) | (out.get(x, y - 1) << 2) |
          (out.get(x + 1, y - 1) << 1) | out.get(x - 1, y);
        const middle = (ref.get(u - 1, v) << 2) | (ref.get(u, v) << 1) | ref.get(u + 1, v);
        const bottom = (ref.get(u, v + 1) << 1) | ref.get(u + 1, v + 1);
        const context = at.length ?
          (target << 9) | (ref.get(u + at[2]!, v + at[3]!) << 8) | (ref.get(u, v - 1) << 7) |
            (ref.get(u + 1, v - 1) << 6) | (middle << 3) | (ref.get(u - 1, v + 1) << 2) | bottom :
          (target << 6) | (ref.get(u, v - 1) << 5) | (middle << 2) | bottom;
        bit = mq.read(states, context);
      }
      if (bit) out.set(x, y);
    }
  }
  return out;
}

interface Contexts {
  generic: Uint8Array;
  refinement: Uint8Array;
}

interface Segment {
  symbols?: Bitmap[];
  contexts?: Contexts;
  patterns?: Bitmap[];
  region?: Bitmap;
  table?: Huffman;
}

class Imports {
  readonly symbols: Bitmap[] = [];
  private readonly tables: Huffman[] = [];
  private next = 0;
  contexts?: Contexts;

  constructor(refs: Segment[], budget: Budget) {
    for (const ref of refs) {
      if (ref.table) this.tables.push(ref.table);
      if (!ref.symbols) continue;
      if (this.symbols.length + ref.symbols.length > maxSymbols) fail('too many imported symbols');
      budget.charge(0, ref.symbols.length * 16);
      for (const symbol of ref.symbols) this.symbols.push(symbol);
      this.contexts = ref.contexts;
    }
  }

  select(choice: number, first: number, count = 2): Huffman {
    if (choice === 3) return this.tables[this.next++] ?? fail('missing custom table');
    if (choice >= count) fail('reserved table selector');
    return standard[first + choice]!;
  }
}

type Field = 'DH' | 'DW' | 'BMSIZE' | 'AI' | 'EX' | 'FS' | 'DS' | 'DT' | 'IT' | 'RI' |
  'RDW' | 'RDH' | 'RDX' | 'RDY' | 'RSIZE';

class Coding {
  readonly mq?: Arithmetic;
  readonly tables: Partial<Record<Field, Huffman>> = {};
  private readonly integers: Partial<Record<Field, Uint8Array>> = {};
  private readonly ids: Uint8Array;
  private readonly length: number;

  constructor(readonly input: Reader, huffman: boolean, total: number, private readonly codes?: Huffman) {
    if (!huffman) this.mq = new Arithmetic(input.rest());
    this.length = Math.ceil(Math.log2(Math.max(1, total)));
    this.ids = new Uint8Array(huffman ? 0 : 1 << this.length);
  }

  read(field: Field): number | null {
    if (this.mq) return this.mq.integer(this.integers[field] ??= new Uint8Array(512));
    return this.tables[field]!.read(this.input);
  }

  number(field: Field): number {
    return this.read(field) ?? fail('unexpected OOB for ' + field);
  }

  small(field: 'IT' | 'RI', bits: number): number {
    const value = this.mq ? this.number(field) : this.input.bits(bits);
    // Arithmetic IT is an integer. Some writers use the full line offset.
    if (value < 0 || value >= (field === 'IT' ? maxPixels : 1 << bits)) fail('invalid ' + field);
    return value;
  }

  symbol(symbols: Bitmap[]): Bitmap {
    const id = this.mq ? this.mq.id(this.ids, this.length) :
      this.codes ? this.codes.read(this.input)! : this.input.bits(Math.max(1, this.length));
    return symbols[id] ?? fail('invalid symbol ID');
  }

  refinement(): Arithmetic {
    if (this.mq) return this.mq;
    const size = this.number('RSIZE');
    this.input.align();
    return new Arithmetic(this.input.take(size));
  }
}

function textTables(coding: Coding, refs: Imports, flags: number): void {
  const tables = coding.tables;
  tables.FS = refs.select(flags & 3, 6);
  tables.DS = refs.select((flags >> 2) & 3, 8, 3);
  tables.DT = refs.select((flags >> 4) & 3, 11, 3);
  tables.RDW = refs.select((flags >> 6) & 3, 14);
  tables.RDH = refs.select((flags >> 8) & 3, 14);
  tables.RDX = refs.select((flags >> 10) & 3, 14);
  tables.RDY = refs.select((flags >> 12) & 3, 14);
  tables.RSIZE = refs.select(flags & 0x4000 ? 3 : 0, 1);
}

function instance(coding: Coding, symbols: Bitmap[], states: Uint8Array, at: number[], canRefine: boolean) {
  const ref = coding.symbol(symbols);
  if (!canRefine || !coding.small('RI', 1)) return ref;
  const dw = coding.number('RDW');
  const dh = coding.number('RDH');
  const dx = Math.floor(dw / 2) + coding.number('RDX');
  const dy = Math.floor(dh / 2) + coding.number('RDY');
  const out = new Bitmap(ref.budget, ref.width + dw, ref.height + dh);
  return refine(out, ref, dx, dy, coding.refinement(), states, at);
}

// 6.4.5. S always advances by the symbol extent minus one. The corner on
// that axis cancels with the pre-placement adjustment to CURS.
function textBitmap(out: Bitmap, coding: Coding, symbols: Bitmap[], count: number,
  flags: number, states: Uint8Array, at: number[]): Bitmap {
  const log = (flags >> 2) & 3;
  const strips = 1 << log;
  const transposed = !!(flags & 64);
  const top = !!(flags & 16);
  const right = !!(flags & 32);
  const offset = (flags << 17) >> 27;
  const op = (flags >> 7) & 3;
  if (count <= 0 || count > 10_000_000) fail('invalid instance count');
  out.budget.charge(count * 32);
  let t = -coding.number('DT') * strips;
  let first = 0;
  let placed = 0;
  while (placed < count) {
    t += coding.number('DT') * strips;
    first += coding.number('FS');
    let s = first;
    for (;;) {
      if (++placed > count) fail('too many symbol instances');
      const line = t + (log ? coding.small('IT', log) : 0);
      const symbol = instance(coding, symbols, states, at, !!(flags & 2));
      const x = transposed ? line - (right ? symbol.width - 1 : 0) : s;
      const y = transposed ? s : line - (top ? 0 : symbol.height - 1);
      out.draw(symbol, x, y, op);
      const delta = coding.read('DS');
      if (delta === null) break;
      s += (transposed ? symbol.height : symbol.width) - 1 + delta + offset;
    }
  }
  return out;
}

function textRegion(input: Reader, refs: Imports, budget: Budget, w: number, h: number): Bitmap {
  const flags = input.u16();
  const huffman = !!(flags & 1);
  const selectors = huffman ? input.u16() : 0;
  const at = flags & 2 && !(flags & 0x8000) ? input.offsets(2) : [];
  const count = input.u32();
  const total = refs.symbols.length;
  if (!total && count) fail('no symbols for text');
  const out = new Bitmap(budget, w, h, !!(flags & 512));
  if (!count) return out;
  if (huffman) budget.charge(0, total * 128);
  const coding = new Coding(input, huffman, total, huffman ? symbolCodes(input, total) : undefined);
  if (huffman) textTables(coding, refs, selectors);
  return textBitmap(out, coding, refs.symbols, count, flags, new Uint8Array(8192), at);
}

function aggregate(out: Bitmap, coding: Coding, symbols: Bitmap[], states: Uint8Array, at: number[]): Bitmap {
  const count = coding.number('AI');
  if (count !== 1) {
    // Table 17 specifies one strip, top left, OR, refinement enabled.
    return textBitmap(out, coding, symbols, count, 0x12, states, at);
  }
  const ref = coding.symbol(symbols);
  const dx = coding.number('RDX');
  const dy = coding.number('RDY');
  return refine(out, ref, dx, dy, coding.refinement(), states, at);
}

function collective(coding: Coding, budget: Budget, widths: number[], height: number, symbols: Bitmap[]): void {
  const size = coding.number('BMSIZE');
  const width = widths.reduce((sum, w) => sum + w, 0);
  area(width, height);
  const input = coding.input;
  input.align();
  const bitmap = size ? mmr(new Reader(input.take(size)), budget, width, height) :
    new Bitmap(budget, width, height, false, input.take(Math.ceil(width / 8) * height));
  let x = 0;
  for (const w of widths) {
    symbols.push(bitmap.crop(x, 0, w, height));
    x += w;
  }
}

function exported(coding: Coding, symbols: Bitmap[], count: number): Bitmap[] {
  const result: Bitmap[] = [];
  let start = 0;
  let include = false;
  let empty = false;
  while (start < symbols.length) {
    const run = coding.number('EX');
    if (run < 0 || start + run > symbols.length || (!run && empty)) fail('invalid export run');
    empty = run === 0;
    if (include) {
      for (let i = start; i < start + run; i++) result.push(symbols[i]!);
    }
    include = !include;
    start += run;
  }
  if (result.length !== count) fail('wrong exported symbol count');
  return result;
}

function dictionary(input: Reader, refs: Imports, budget: Budget): Segment {
  const flags = input.u16();
  const huffman = !!(flags & 1);
  const combine = !!(flags & 2);
  const template = (flags >> 10) & 3;
  const at = huffman ? [] : input.offsets(template ? 1 : 4);
  const rat = combine && !(flags & 4096) ? input.offsets(2) : [];
  const count = input.u32();
  const symbols = refs.symbols;
  const total = symbols.length + input.u32();
  if (total > maxSymbols || count > total) fail('invalid dictionary size');
  if (!total && !(flags & 768)) return { symbols: [] };
  const coding = new Coding(input, huffman, total);
  if (huffman) {
    coding.tables.DH = refs.select((flags >> 2) & 3, 4);
    coding.tables.DW = refs.select((flags >> 4) & 3, 2);
    coding.tables.BMSIZE = refs.select(flags & 64 ? 3 : 0, 1);
    coding.tables.AI = refs.select(flags & 128 ? 3 : 0, 1);
    coding.tables.EX = standard[1]!;
    if (combine) textTables(coding, refs, 0x1540);
  }
  const saved = flags & 256 ? refs.contexts ?? fail('missing retained contexts') : undefined;
  const contexts = {
    generic: genericStates(template, saved?.generic),
    refinement: saved?.refinement.slice() ?? new Uint8Array(8192),
  };
  budget.charge(0, contexts.generic.length + contexts.refinement.length + total * 16);
  let height = 0;
  while (symbols.length < total) {
    height += coding.number('DH');
    let width = 0;
    const start = symbols.length;
    const widths: number[] = [];
    for (;;) {
      const delta = coding.read('DW');
      if (delta === null) break;
      if (symbols.length + widths.length >= total) fail('too many symbols');
      width += delta;
      area(width, height);
      if (combine) {
        symbols.push(aggregate(new Bitmap(budget, width, height), coding, symbols, contexts.refinement, rat));
      } else if (huffman) {
        widths.push(width);
      } else {
        symbols.push(generic(new Bitmap(budget, width, height), coding.mq!, contexts.generic, template, at));
      }
    }
    if (widths.length) collective(coding, budget, widths, height, symbols);
    if (symbols.length === start) fail('empty height class');
  }
  return { symbols: exported(coding, symbols, count), contexts: flags & 512 ? contexts : undefined };
}

function patterns(input: Reader, budget: Budget): Bitmap[] {
  const flags = input.byte();
  const w = input.byte();
  const h = input.byte();
  const count = input.u32() + 1;
  if (count > maxSymbols) fail('too many patterns');
  const template = (flags >> 1) & 3;
  const bitmap = flags & 1 ? mmr(input, budget, w * count, h) :
    generic(new Bitmap(budget, w * count, h), new Arithmetic(input.rest()), genericStates(template),
      template, [-w, 0, -3, -1, 2, -2, -2, -2]);
  return Array.from({ length: count }, (_, i) => bitmap.crop(i * w, 0, w, h));
}

function halftone(input: Reader, budget: Budget, w: number, h: number, tiles: Bitmap[]): Bitmap {
  const flags = input.byte();
  const template = (flags >> 1) & 3;
  const op = (flags >> 4) & 7;
  const cols = input.u32();
  const rows = input.u32();
  const gx = input.u32() | 0;
  const gy = input.u32() | 0;
  const rx = input.u16();
  const ry = input.u16();
  const out = new Bitmap(budget, w, h, !!(flags & 128));
  const depth = Math.ceil(Math.log2(tiles.length));
  budget.charge(area(cols, rows) * (1 + depth));
  const xAt = (i: number, j: number) => Math.floor((gx + j * ry + i * rx) / 256);
  const yAt = (i: number, j: number) => Math.floor((gy + j * rx - i * ry) / 256);
  let skip: Bitmap | undefined;
  if (flags & 8) {
    if (flags & 1) fail('invalid skip flag for MMR');
    skip = new Bitmap(budget, cols, rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = xAt(i, j);
        const y = yAt(i, j);
        if (x >= w || y >= h || x + tiles[0]!.width <= 0 || y + tiles[0]!.height <= 0) skip.set(i, j);
      }
    }
  }
  const planes: Bitmap[] = [];
  const mq = flags & 1 || !depth ? undefined : new Arithmetic(input.rest());
  const states = genericStates(template);
  const at = [template < 2 ? 3 : 2, -1, -3, -1, 2, -2, -2, -2];
  for (let n = 0; n < depth; n++) {
    planes.push(mq ? generic(new Bitmap(budget, cols, rows), mq, states, template, at, false, skip) :
      mmr(input, budget, cols, rows, true));
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (skip?.get(i, j)) continue;
      // Annex C. Convert the Gray bits in most-significant-first order.
      let index = 0;
      for (const plane of planes) index = index * 2 + ((index & 1) ^ plane.get(i, j));
      out.draw(tiles[index] ?? fail('invalid pattern index'), xAt(i, j), yAt(i, j), op);
    }
  }
  return out;
}

function pageInfo(input: Reader, budget: Budget) {
  const width = input.u32();
  const height = input.u32();
  input.take(8);
  const flags = input.byte();
  const stripes = input.u16();
  const unknown = height === 0xffffffff;
  if (unknown && !(stripes & 0x8000)) fail('unknown height without striping');
  const bitmap = new Bitmap(budget, width, unknown ? 1 : height, !!(flags & 4));
  return { bitmap, unknown, flags, lastRow: -1 };
}

type Page = ReturnType<typeof pageInfo>;

function region(type: number, input: Reader, refs: Segment[], page: Page, actualRows?: number): Segment {
  const w = input.u32();
  const declared = input.u32();
  const h = actualRows ?? declared;
  if (h > declared) fail('invalid row count');
  const x = input.u32();
  const y = input.u32();
  const flags = input.byte();
  if (flags & 8) fail('colour regions not supported');
  const { bitmap } = page;
  const budget = bitmap.budget;
  area(w, h);
  const immediate = !!(type & 2);
  if (page.unknown && immediate) bitmap.grow(y + h);
  let op = page.flags & 64 ? flags & 7 : (page.flags >> 3) & 3;
  let result: Bitmap;
  switch (type & ~3) {
    case 4:
      result = textRegion(input, new Imports(refs, budget), budget, w, h);
      break;
    case 20:
      result = halftone(input, budget, w, h, refs[0]?.patterns ?? fail('missing pattern dictionary'));
      break;
    case 36: {
      const coding = input.byte();
      if (coding & 0xf0) fail('extended generic template not supported');
      const template = (coding >> 1) & 3;
      if (coding & 1) result = mmr(input, budget, w, h);
      else {
        const at = input.offsets(template ? 1 : 4);
        result = generic(new Bitmap(budget, w, h), new Arithmetic(input.rest()),
          genericStates(template), template, at, !!(coding & 8));
      }
      break;
    }
    case 40: {
      const coding = input.byte();
      const at = coding & 1 ? [] : input.offsets(2);
      const ref = refs.length ? refs[0]!.region ?? fail('missing refinement reference') : bitmap.crop(x, y, w, h);
      if (!refs.length) op = 4;
      result = refine(new Bitmap(budget, w, h), ref, 0, 0, new Arithmetic(input.rest()),
        new Uint8Array(8192), at, !!(coding & 2));
      break;
    }
    default: return fail('region type not supported');
  }
  if (!immediate) return { region: result };
  bitmap.draw(result, x, y, op);
  return {};
}

function unknownLength(input: Reader): { body: Reader; rows: number } {
  // 7.2.7. Skip the adaptive coordinates, which may themselves resemble a marker.
  const data = input.rest();
  const flags = data[17] ?? fail('truncated generic region');
  const fax = !!(flags & 1);
  const start = 18 + (fax ? 0 : flags & 6 ? 2 : 8);
  for (let i = start; i + 6 <= data.length; i++) {
    if (data[i] !== (fax ? 0 : 255) || data[i + 1] !== (fax ? 0 : 172)) continue;
    const body = new Reader(input.take(i + 2));
    return { body, rows: input.u32() };
  }
  return fail('missing generic region terminator');
}

function referenceCount(input: Reader): number {
  const first = input.byte();
  let count = first >> 5;
  if (count === 7) {
    input.pos--;
    count = input.u32() & 0x1fffffff;
    if (count > 65536) fail('too many segment references');
    input.take(Math.ceil((count + 1) / 8));
  } else if (count > 4) fail('invalid reference count');
  return count;
}

function references(input: Reader, number: number, segments: Map<number, Segment>): Segment[] {
  const count = referenceCount(input);
  const refs: Segment[] = [];
  for (let i = 0; i < count; i++) {
    const id = number <= 256 ? input.byte() : number <= 65536 ? input.u16() : input.u32();
    refs.push(segments.get(id) ?? fail('missing segment ' + id));
  }
  return refs;
}

// T.88 Annex D. In random-access files all headers precede all bodies.
function segmentBodies(input: Reader): Reader {
  if (input.data[0] !== 0x97 || input.u32() !== 0x974a4232) {
    input.pos = 0;
    return input;
  }
  if (input.u32() !== 0x0d0a1a0a) fail('invalid file signature');
  const flags = input.byte();
  if (!(flags & 2) && input.u32() !== 1) fail('expected one page');
  if (flags & 1) return input;
  const bodies = new Reader(input.data);
  bodies.pos = input.pos;
  for (let i = 0; i < 100_000; i++) {
    const number = bodies.u32();
    const header = bodies.byte();
    const size = number <= 256 ? 1 : number <= 65536 ? 2 : 4;
    bodies.take(referenceCount(bodies) * size + (header & 64 ? 4 : 1) + 4);
    if ((header & 63) === 51) return bodies;
  }
  return fail('too many segments');
}

/** PDF embedded organisation (T.88 Annex D), one page with optional shared segments. */
export function decodeJbig2(data: Uint8Array, globals?: Uint8Array): Bilevel {
  const budget = new Budget();
  const segments = new Map<number, Segment>();
  let page: Page | undefined;
  for (const stream of globals ? [globals, data] : [data]) {
    const input = new Reader(stream);
    const bodies = segmentBodies(input);
    while (input.pos < stream.length) {
      if (segments.size >= 100_000) fail('too many segments');
      const number = input.u32();
      if (segments.has(number)) fail('duplicate segment number');
      const flags = input.byte();
      const type = flags & 63;
      const refs = references(input, number, segments);
      input.take(flags & 64 ? 4 : 1);
      const length = input.u32();
      let body: Reader;
      let rows: number | undefined;
      if (length === 0xffffffff) {
        if (type !== 38 && type !== 39) fail('unknown segment length not supported');
        ({ body, rows } = unknownLength(bodies));
      } else body = new Reader(bodies.take(length));
      let segment: Segment = {};
      switch (type) {
        case 0: segment = dictionary(body, new Imports(refs, budget), budget); break;
        case 16: segment.patterns = patterns(body, budget); break;
        case 4: case 6: case 7:
        case 20: case 22: case 23:
        case 36: case 38: case 39:
        case 40: case 42: case 43:
          segment = region(type, body, refs, page ?? fail('region before page'), rows);
          break;
        case 48:
          if (page) fail('multiple pages not supported');
          page = pageInfo(body, budget);
          break;
        case 50: {
          const end = body.u32();
          if (!page || end <= page.lastRow) fail('invalid stripe end');
          if (page.unknown) page.bitmap.grow(end + 1);
          if (end >= page.bitmap.height) fail('stripe outside page');
          page.lastRow = end;
          break;
        }
        case 49: case 51: case 52: break;
        case 53: segment.table = customTable(body, budget); break;
        case 62:
          if (body.u32() & 0x80000000) fail('essential extension not supported');
          break;
        default: fail('segment type ' + type + ' not supported');
      }
      segments.set(number, segment);
      if (type === 51) break;
    }
  }
  if (!page) fail('missing page information');
  const { width, height, stride, data: pixels } = page.bitmap;
  return { width, height, data: pixels.subarray(0, stride * height) };
}
