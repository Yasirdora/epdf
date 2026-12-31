import { constants, deflateRawSync, deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { inflate, inflateZlib } from '../src/inflate.js';

let seed = 17;
const random = Buffer.from(Array.from({ length: 40000 }, () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) >>> 24));
const repeated = Buffer.from('abcde'.repeat(9000));

it.each(Array.from({ length: 10 }, (_, i) => i))('matches zlib on random and repetitive data at level %i', (level) => {
  for (const data of [random, repeated]) {
    expect(data.equals(inflateZlib(deflateSync(data, { level })))).toBe(true);
    expect(data.equals(inflate(deflateRawSync(data, { level })))).toBe(true);
  }
});

it('returns the available bytes of a cut stored block', () => {
  const cut = deflateSync(random, { level: 0 }).subarray(0, 107);
  expect(random.subarray(0, 100).equals(inflateZlib(cut))).toBe(true);
});

it('keeps the decoded prefix of a cut compressed block', () => {
  const packed = deflateSync(repeated);
  const part = inflateZlib(packed.subarray(0, packed.length >> 1));
  expect(part.length).toBeGreaterThan(0);
  expect(part.length).toBeLessThan(repeated.length);
  expect(repeated.subarray(0, part.length).equals(part)).toBe(true);
});

it('stops a back reference that crosses the output limit', () => {
  expect(() => inflate(deflateRawSync(repeated), 0, 1024)).toThrow(/larger/);
});

it('tells data that was cut off inside a block from data that only lacks its last block', () => {
  const flushed = deflateSync(repeated, { finishFlush: constants.Z_SYNC_FLUSH });
  let damaged = 0;
  expect(repeated.equals(inflateZlib(flushed, () => damaged++))).toBe(true);
  expect(damaged).toBe(0);
  inflateZlib(flushed.subarray(0, flushed.length - 9), () => damaged++);
  expect(damaged).toBe(1);
  inflateZlib(deflateSync(repeated), () => damaged++);
  expect(damaged).toBe(1);
});
