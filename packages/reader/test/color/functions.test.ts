import { expect, it } from 'vitest';
import { Stream, type PdfValue } from '../../src/objects.js';
import { makeFunction } from '../../src/functions.js';
import { Bits, dict, exponential, program, read } from './helpers.js';

function sampled(bits: number, data: number[], options: Record<string, PdfValue> = {}): Stream {
  const writer = new Bits();
  for (const value of data) writer.write(value, bits);
  return new Stream(dict({ FunctionType: 0, Domain: [0, 1], Range: [0, 1], Size: [data.length],
    BitsPerSample: bits, ...options }), writer.bytes());
}

it.each(Array.from({ length: 32 }, (_, i) => i + 1))('reads packed unsigned %i-bit samples', bits => {
  const max = 2 ** bits - 1;
  const mid = Math.round(max * 0.64);
  const f = makeFunction(sampled(bits, [0, mid, max, 0]), read);
  expect(f([1 / 3])[0]).toBeCloseTo(mid / max, 12);
  expect(f([0.5])[0]).toBeCloseTo((mid / max + 1) / 2, 12);
  expect(f([2 / 3])).toEqual([1]);
  expect(f([1])).toEqual([0]);
});

it('interpolates interleaved outputs with the first dimension varying fastest', () => {
  const f = makeFunction(sampled(8, [0, 255, 100, 255, 200, 0, 0, 0], {
    Size: [2, 2, 1], Domain: [0, 2, -1, 1, 2, 4], Range: [0, 255, 0, 1],
    Encode: [1, 0, 0, 1, 0, 0], Decode: [0, 255, 1, 0],
  }), read);
  expect(f([2, 1, 3])).toEqual([200, 1]);
  expect(f([1, -0.5, 4])).toEqual([62.5, 0.25]);
  expect(f([-10, -8, 6])).toEqual([100, 0]);
});

it('clips inputs, then outputs, and combines functions in order', () => {
  const square = exponential(2, [1, 0], [0, 2]);
  square.entries.set('Range', [0, 1, 0, 0.4]);
  const f = makeFunction([square, exponential()], read);
  expect(f([0.5])).toEqual([0.75, 0.4, 0.5]);
  expect(f([2])).toEqual([0, 0.4, 1]);
});

it('uses the right interval at a stitch and honors decreasing Encode', () => {
  const f = makeFunction(dict({ FunctionType: 3, Domain: [0, 4], Functions: [exponential(), exponential(2)],
    Bounds: [1], Encode: [1, 0, 1, 0] }), read);
  expect(f([0.75])).toEqual([0.25]);
  expect(f([1])).toEqual([1]);
  expect(f([2.5])).toEqual([0.25]);
  expect(f([8])).toEqual([0]);
});

it('compiles nested calculator branches once, including comments and adjacent braces', () => {
  const s = program('{% test\rdup .5 lt {dup .25 le {pop 0} if}{1 exch sub}ifelse}');
  let calls = 0;
  const f = makeFunction(s, stream => { calls++; return stream.raw; });
  s.raw.fill(0);
  expect([0.25, 0.3, 0.75].map(x => f([x])[0])).toEqual([0, 0.3, 0.25]);
  expect(calls).toBe(1);
});

it.each([
  ['90 sin 180 cos sub', 2], ['-1 0 atan', 270], ['100 log 1 ln add', 2],
  ['9 sqrt 2 exp', 9], ['-5 2 idiv -5 2 mod add', -3], ['-1.5 round', -1],
  ['-2.6 cvi abs cvr 1.1 ceiling mul', 4], ['1 2 3 3 -1 roll pop exch pop', 3],
  ['1 2 2 copy add add add', 6], ['4 5 1 index mul add', 24],
  ['-1 -31 bitshift', 1], ['7 2 xor 2 bitshift', 20], ['0 not', -1],
  ['true false or true and not {0}{1} ifelse', 1], ['1 2 ne 2 2 eq xor {3}{4} ifelse', 4],
] as const)('evaluates %s', (expression, expected) => {
  const s = program('{ pop ' + expression + ' }', [0, 1], [-500, 500]);
  expect(makeFunction(s, read)([0])[0]).toBeCloseTo(expected, 10);
});

it.each(['{pop pop}', '{0 div}', '{-1 sqrt}', '{1 index}', '{-1 copy}', '{1 {1} if}',
  '{true}', '{ 2 add', '{ } extra', '{ 1 }', '{constructor}', '{loop}', '{' + '{'.repeat(70)])(
  'rejects invalid calculator %s', text => {
    expect(() => makeFunction(program(text), read)([0.5])).toThrow(/^functions:/);
  });

it('rejects cycles and unbounded sample dimensions before reading', () => {
  const array: PdfValue[] = [];
  array.push(array);
  expect(() => makeFunction(array, read)).toThrow(/^functions:/);
  expect(() => makeFunction(sampled(2, [], { Size: [2 ** 40] }), read)).toThrow(/^functions:/);
  expect(() => makeFunction(sampled(16, [0], { Size: [2] }), read)).toThrow(/truncated/);
  expect(() => makeFunction(sampled(1, [1], { Order: 3 }), read)).toThrow(/not supported/);
});
