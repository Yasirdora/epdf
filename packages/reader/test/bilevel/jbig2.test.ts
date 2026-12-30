import { expect, test } from 'vitest';
import { decodeJbig2 } from '../../src/images/jbig2.js';

const u16 = (n: number) => [n >>> 8, n & 255];
const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 65535)];
const hex = (s: string) => [...Buffer.from(s.replace(/\s/g, ''), 'hex')];

function segment(id: number, type: number, bytes: number[], refs: number[] = [], unknown = false) {
  return [...u32(id), type, refs.length << 5, ...refs, id === 0 ? 0 : 1,
    ...u32(unknown ? -1 : bytes.length), ...bytes];
}

function page(w: number, h: number, flags = 1) {
  return segment(1, 48, [...u32(w), ...u32(h), ...u32(0), ...u32(0), flags, ...u16(h < 0 ? 0x8100 : 0)]);
}

function region(w: number, h: number, x = 0, y = 0, op = 0) {
  return [...u32(w), ...u32(h), ...u32(x), ...u32(y), op];
}

// T.88 H.1, split into embedded segments. Pages 1 and 2 encode the same pixels.
const globals = Uint8Array.from(segment(0, 0, hex('0001 00000001 00000001 e9cbf40026af04bff0782fe00040')));
const grid = [...region(32, 36, 16, 15)];
const steps = [...u32(8), ...u32(9), ...u32(0), ...u32(0), ...u16(1024), ...u16(0)];
const first = [
  ...page(64, 56),
  ...segment(2, 0, hex('0001 00000002 00000002 e5cdf80079e0841081f08210861079f00080')),
  ...segment(3, 7, [...region(37, 8, 4, 1), ...hex('0c09 0010 00000005 0110'), ...Array(15).fill(0),
    ...hex('0c4007087041d0')], [0, 2]),
  ...segment(4, 39, [...region(54, 44, 4, 11), ...hex('0126a071cea7'), ...Array(19).fill(255), 248, 240]),
  ...segment(5, 16, hex(`010404 0000000f 20d184611845f2f97c8f11c39e45f2f97d42850a
    aa84622feeec446222352a0a83b9dcee7780`)),
  ...segment(6, 23, [...grid, 1, ...steps, ...hex(`aaaaaaaa80080080 36d5556b5ad4004004
    2ee952d2d2d28aa54a002002 23e09524b4928a4a925492d24a292a4940040040`)], [5]),
];
const second = [
  ...page(64, 56),
  ...segment(9, 0, hex('0800 02ff 00000002 00000002 4fe78c200e1dc7cf0111c4b26fffac')),
  ...segment(10, 7, [...region(37, 8, 4, 1), ...hex('0c08 00000005 8d6e5a124085ffac')], [0, 9]),
  ...segment(11, 39, [...region(54, 44, 4, 11), ...hex('08 03fffdff02fefefe 04eeed87fbcb2bffac')]),
  ...segment(12, 16, hex('060404 0000000f 90716b6d99a7aa497df2e5481fdc68bc6e40bbffac')),
  ...segment(13, 23, [...grid, 2, ...steps, ...hex('87cb821e66a414eb3c4a15faccd6f3b16f4cedbfa7bfffac')], [12]),
];
const third = [
  ...page(37, 8),
  ...segment(16, 0, hex('0800 02ff 00000001 00000001 4fe78d681b142f3fffac')),
  ...segment(17, 0, hex('0802 02ff ffffffff 00000003 00000002 4fe9d7d590c3b526a7fb6d14983fffac'), [16]),
  ...segment(18, 7, [...region(37, 8), ...hex('8c12 00000004 a95c8bf4c37d966a28e5768fffac')], [17]),
];

test('Annex H.1 Huffman/MMR and arithmetic pages agree', () => {
  const one = decodeJbig2(Uint8Array.from(first), globals);
  const two = decodeJbig2(Uint8Array.from(second), globals);
  expect(two).toEqual(one);
});

test('Annex H.1 refinement and aggregation reproduce the text of page 1', () => {
  const one = decodeJbig2(Uint8Array.from(first), globals);
  const three = decodeJbig2(Uint8Array.from(third));
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 37; x++) {
      const bit = (one.data[(y + 1) * 8 + ((x + 4) >> 3)]! >> (7 - ((x + 4) & 7))) & 1;
      expect((three.data[y * 5 + (x >> 3)]! >> (7 - (x & 7))) & 1).toBe(bit);
    }
  }
});

// T.88 E.2. Keep a pending byte so a carry can change the stuffing decision.
const probability = [
  0x5601, 0x3401, 0x1801, 0x0ac1, 0x0521, 0x0221, 0x5601, 0x5401,
  0x4801, 0x3801, 0x3001, 0x2401, 0x1c01, 0x1601, 0x5601, 0x5401,
  0x5101, 0x4801, 0x3801, 0x3401, 0x3001, 0x2801, 0x2401, 0x2201,
  0x1c01, 0x1801, 0x1601, 0x1401, 0x1201, 0x1101, 0x0ac1, 0x09c1,
  0x08a1, 0x0521, 0x0441, 0x02a1, 0x0221, 0x0141, 0x0111, 0x0085,
  0x0049, 0x0025, 0x0015, 0x0009, 0x0005, 1,
];
const less = [
  1, 6, 9, 12, 29, 33, 6, 14, 14, 14, 17, 18, 20, 21, 14, 14,
  15, 16, 17, 18, 19, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
  30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43,
];

class Encoder {
  private range = 0x8000;
  private low = 0;
  private space = 12;
  private bytes = [0];
  constructor(private states = new Map<string, number>()) {}

  integer(field: string, value: number | null): void {
    const n = Math.abs(value ?? 0);
    if (n >= 20) throw new Error('test integer too large');
    const bits = (value === null || value < 0 ? '1' : '0') +
      (n < 4 ? '0' + n.toString(2).padStart(2, '0') : '10' + (n - 4).toString(2).padStart(4, '0'));
    let prefix = '';
    for (const bit of bits) {
      this.bit(field + prefix, +bit);
      prefix += bit;
    }
  }

  private emit(): void {
    const last = this.bytes.length - 1;
    if (this.bytes[last] !== 255 && this.low >= 0x8000000) {
      this.bytes[last]!++;
      this.low -= 0x8000000;
    }
    this.space = this.bytes[last] === 255 ? 7 : 8;
    const unit = 2 ** (27 - this.space);
    this.bytes.push(Math.floor(this.low / unit));
    this.low %= unit;
  }

  bit(context: string, bit: number): void {
    const state = this.states.get(context) ?? 0;
    const i = state & 63;
    const q = probability[i]!;
    const rare = bit !== (state >> 6);
    this.range -= q;
    if (rare === (this.range < q)) this.low += q;
    else this.range = q;
    if (this.range >= 32768) return;
    let next = rare ? less[i]! : i === 5 ? 38 : i === 13 ? 29 : Math.min(45, i + 1);
    if (rare && [0, 6, 14].includes(i)) next |= 64;
    this.states.set(context, next ^ (state & 64));
    while (this.range < 32768) {
      this.range *= 2;
      this.low *= 2;
      if (--this.space === 0) this.emit();
    }
  }

  finish(): number[] {
    const end = this.low + this.range;
    this.low |= 65535;
    if (this.low >= end) this.low -= 32768;
    for (let i = 0; i < 2; i++) {
      this.low *= 2 ** this.space;
      this.emit();
    }
    if (this.bytes[this.bytes.length - 1] !== 255) this.bytes.push(255);
    this.bytes.push(172);
    return this.bytes.slice(1);
  }
}

test('T.88 H.2 arithmetic coder sequence', () => {
  const encoder = new Encoder();
  for (const byte of hex('00020051000000c00352872aaaaaaaaa 82c02000fcd79ef6bf7fed904f46a3bf')) {
    for (let i = 7; i >= 0; i--) encoder.bit('', (byte >> i) & 1);
  }
  expect(encoder.finish()).toEqual(hex('84c73bfce1a1430402200000410dbb86 f4317fff88ff37471adb6adfffac'));
});

function packed(bits: string): number[] {
  const bytes: number[] = [];
  for (let x = 0; x < bits.length; x += 8) bytes.push(parseInt(bits.slice(x, x + 8).padEnd(8, '0'), 2));
  return bytes;
}

const offsets = [[3, -1, -3, -1, 2, -2, -2, -2], [3, -1], [2, -1], [2, -1]];

function encodeRows(rows: string[], template: number, at = offsets[template]!, typical = false) {
  const encoder = new Encoder();
  const context = [0x9b25, 0x795, 0xe5, 0x195][template]!;
  let previous = false;
  for (let y = 0; y < rows.length; y++) {
    if (typical) {
      const same = rows[y] === rows[y - 1];
      encoder.bit(String(context), +(same !== previous));
      previous = same;
      if (same) continue;
    }
    for (let x = 0; x < rows[y]!.length; x++) {
      const get = (i: number, j: number) => rows[y + j]?.[x + i] ?? '0';
      const run = (j: number, start: number, n: number) =>
        Array.from({ length: n }, (_, i) => get(start + i, j)).join('');
      const a = (n: number) => get(at[2 * n]!, at[2 * n + 1]!);
      const key = [
        () => a(3) + run(-2, -1, 3) + a(2) + a(1) + run(-1, -2, 5) + a(0) + run(0, -4, 4),
        () => run(-2, -1, 4) + run(-1, -2, 5) + a(0) + run(0, -3, 3),
        () => run(-2, -1, 3) + run(-1, -2, 4) + a(0) + run(0, -2, 2),
        () => run(-1, -3, 5) + a(0) + run(0, -4, 4),
      ][template]!();
      encoder.bit(String(parseInt(key, 2)), Number(rows[y]![x]));
    }
  }
  return [template * 2 + (typical ? 8 : 0), ...at, ...encoder.finish()];
}

for (let t = 0; t < 4; t++) {
  test('MQ picture round trip with typical rows, template ' + t, () => {
    const rows: string[] = [];
    let seed = 923;
    for (let i = 0; i < 60; i++) {
      const row = Array.from({ length: 45 }, () => {
        seed = seed * 16807 % 2147483647;
        return seed % 2;
      }).join('');
      rows.push(row, row, row);
    }
    const encoded = encodeRows(rows, t, t ? [-5, 0] : [4, -1, -5, -1, 1, -3, -7, 0], true);
    const data = [...page(45, rows.length), ...segment(2, 38, [...region(45, rows.length), ...encoded])];
    expect(decodeJbig2(Uint8Array.from(data)).data).toEqual(Uint8Array.from(rows.flatMap(packed)));
  });
}

function decode(...parts: number[][]) {
  return decodeJbig2(Uint8Array.from(parts.flat()));
}

function fax(bits: string) {
  return [1, ...packed(bits + '000000000001'.repeat(2))];
}

test('unknown generic lengths and page height, both terminators and stripe ends', () => {
  const rows = ['10011', '00110'];
  const image = decode(page(5, -1),
    segment(2, 38, [...region(5, 8), ...encodeRows(rows, 2), ...u32(2)], [], true),
    segment(3, 50, u32(1)),
    segment(4, 38, [...region(5, 3, 0, 3), ...fax('001' + '00110101' + '0011'), 0, 0, ...u32(1)], [], true),
    segment(5, 50, u32(4)), segment(6, 49, []));
  expect(image).toEqual({ width: 5, height: 5, data: Uint8Array.of(152, 48, 0, 248, 0) });
});

test('a striped black page keeps white padding when its buffer grows', () => {
  expect([...decode(page(3, -1, 4), segment(2, 50, u32(1)), segment(3, 50, u32(4))).data])
    .toEqual([224, 224, 224, 224, 224]);
});

test.each([0b1110, 0b1000, 0b0110, 0b1001, 0b1010])('external combination yielding %i', expected => {
  const op = [14, 8, 6, 9, 10].indexOf(expected);
  const image = decode(page(4, 1, 64),
    segment(2, 38, [...region(4, 1), ...encodeRows(['1100'], 3)]),
    segment(3, 38, [...region(4, 1, 0, 0, op), ...encodeRows(['1010'], 1)]));
  expect(image.data[0]).toBe(expected << 4);
});

test('page combination takes precedence without the override flag', () => {
  const image = decode(page(4, 1, 4 | 16), segment(2, 38, [...region(4, 1), ...encodeRows(['1001'], 3)]));
  expect(image.data[0]).toBe(0x60);
});

// A one-entry custom table encodes height 2. The collective bitmap is raw.
const heightTable = segment(2, 53, [0, ...u32(2), ...u32(3), ...packed('1000')]);
const single = segment(3, 0, [...u16(13), ...u32(1), ...u32(1),
  ...packed('0' + '110' + '111111' + '00000'), 128, 192, ...packed('00000' + '00001')], [2]);

function huffmanText(id: number, dictionary: number, flags: number, body: number[]) {
  const codes = packed('00000001' + '0'.repeat(33 * 4) + '0');
  return segment(id, 6, [...region(5, 5), ...u16(flags | 1), ...u16(0), ...u32(1), ...codes, ...body], [dictionary]);
}

const atOne = '0' + '100' + '000000001' + '0';

for (let corner = 0; corner < 4; corner++) {
  for (const transposed of [false, true]) {
    test('custom height and text corner ' + corner + ', transposed=' + transposed, () => {
      const flags = corner * 16 + (transposed ? 64 : 0);
      const text = huffmanText(4, 3, flags, packed(atOne + '01'));
      const image = decode(page(5, 5), heightTable, single, text);
      const x = transposed && corner >= 2 ? 0 : 1;
      const y = !transposed && !(corner & 1) ? 0 : 1;
      const expected = new Uint8Array(5);
      expected[y] = 128 >> x;
      expected[y + 1] = 192 >> x;
      expect(image.data).toEqual(expected);
    });
  }
}

function invertedSymbol() {
  // Template 1, four different contexts for this 2x2 reference.
  const encoder = new Encoder();
  [0, 1, 0, 0].forEach((bit, i) => encoder.bit(String(i), bit));
  return encoder.finish();
}


test('Huffman text with embedded arithmetic refinement', () => {
  const bits = invertedSymbol();
  const size = bits.length.toString(2).padStart(5, '0');
  const body = [...packed(atOne + '1' + '0000' + size), ...bits, ...packed('01')];
  const image = decode(page(5, 5), heightTable, single, huffmanText(4, 3, 0x8012, body));
  expect([...image.data]).toEqual([0, 32, 0, 0, 0]);
});

test('Huffman symbol aggregation uses fixed length IDs and exports the new symbol', () => {
  const header = [...u16(0x1003), ...u32(1), ...u32(1)];
  const dimensions = '10' + '1110001';
  const instances = '00010' + '00' + '000000000' + '00' + '001' + '00' + '01';
  const aggregate = segment(4, 0, [...header, ...packed(dimensions + instances + '111111' + '00001' + '00001')], [3]);
  const image = decode(page(5, 5), heightTable, single, aggregate, huffmanText(5, 4, 16, packed(atOne + '01')));
  expect([...image.data]).toEqual([0, 80, 120, 0, 0]);
});

test('refinement from a region buffer and from the page with typical prediction', () => {
  const reference = [...region(5, 2), ...encodeRows(['00000', '00000'], 2)];
  for (const intermediate of [false, true]) {
    const encoder = new Encoder();
    encoder.bit('8', 1);
    encoder.bit('8', 0);
    const image = decode(page(5, 2, 68),
      segment(2, intermediate ? 36 : 38, [...reference.slice(0, 16), 4, ...reference.slice(17)]),
      segment(3, 42, [...region(5, 2, 0, 0, 4), 3, ...encoder.finish()], intermediate ? [2] : []));
    expect([...image.data]).toEqual([0, 0]);
  }
});

test('truncation, unsupported features, and invalid sizes are explicit errors', () => {
  for (const part of [
    page(10001, 10000), page(0, 0), page(10, 2).slice(0, -1), [],
    [...page(5, 5), ...segment(2, 38, [...region(5, 1), 1, 0])],
    [...page(5, 5), ...segment(2, 38, [...region(1, 1), 0], [], true)],
    [...page(5, 5), ...segment(2, 38, [...region(1, 1), 2, 0, 0, 0])],
    [...page(5, 5), ...segment(2, 0, [0, 1, ...u32(0), ...u32(-1)])],
    [...page(5, 5), ...segment(2, 6, [], [99])],
    [...page(5, 5), ...segment(2, 53, [0, ...u32(0), ...u32(-1)])],
  ]) expect(() => decode(part)).toThrow(/^JBIG2:/);
  expect(() => decode(page(1, 1), segment(2, 38, [...region(1, 1), 16]))).toThrow(/not supported/);
  expect(() => decode(segment(0, 62, u32(0x80000001)))).toThrow(/not supported/);
});

test('retained bitmap statistics survive a dictionary boundary, integer statistics reset', () => {
  const states = new Map<string, number>();
  function make(id: number, keep: boolean) {
    const mq = new Encoder(states);
    mq.integer('DH', 1);
    mq.integer('DW', 5);
    for (let i = 0; i < 5; i++) mq.bit('pixel', +(i === 4));
    mq.integer('DW', null);
    mq.integer('EX', keep ? 1 : 0);
    if (!keep) mq.integer('EX', 1);
    for (const key of states.keys()) if (key !== 'pixel') states.delete(key);
    const header = [...u16(keep ? 0x0a00 : 0x0900), 2, 255, ...u32(keep ? 0 : 1), ...u32(1)];
    return segment(id, 0, [...header, ...mq.finish()], keep ? [] : [2]);
  }
  const text = huffmanText(4, 3, 16, packed('00' + '000000000' + '0' + '01'));
  const image = decode(page(5, 5), make(2, true), make(3, false), text);
  expect([...image.data]).toEqual([8, 0, 0, 0, 0]);
});

test('Huffman refinement dictionary selects the imported symbol', () => {
  const bits = invertedSymbol();
  const fields = '10' + '110' + '00001' + '0' + '00' + bits.length.toString(2).padStart(5, '0');
  const refined = segment(4, 0, [...u16(0x1003), ...u32(1), ...u32(1),
    ...packed(fields), ...bits, ...packed('111111' + '00001' + '00001')], [3]);
  const text = huffmanText(5, 4, 16, packed(atOne + '01'));
  expect([...decode(page(5, 5), heightTable, single, refined, text).data]).toEqual([0, 32, 0, 0, 0]);
});

test('halftone skips grid positions off the page with a signed grid origin', () => {
  const dictionary = segment(2, 16, [1, 1, 1, ...u32(1), ...fax('001' + '000111' + '010').slice(1)]);
  const mq = new Encoder();
  mq.bit('zero', 1);
  mq.bit('one', 0);
  const halftone = segment(3, 22, [...region(2, 1), 8, ...u32(3), ...u32(1),
    ...u32(-256), ...u32(0), ...u16(256), ...u16(0), ...mq.finish()], [2]);
  expect([...decode(page(2, 1), dictionary, halftone).data]).toEqual([128]);
});
