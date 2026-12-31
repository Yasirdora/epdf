import { expect, it } from 'vitest';
import { openFont } from '../../src/fonts/index.js';
import { long, numbers, sfnt, text, word, zeros } from './fixtures.js';

const path = [0, 10, 20, 1, 40, 20, 3];
const line = [...numbers(10, 20), 21, ...numbers(30), 6, 14];
const body = text('/lenIV -1 def /Subrs 0 array noaccess def end noaccess put\n');
const chars = [...text('/CharStrings 1 dict dup begin /A 9 RD '), ...numbers(0, 50), 13, ...line, ...text(' ND end')];

it('ends Subrs before dup/CharStrings', () => {
  expect(openFont(Uint8Array.from([...body, ...text('dup'), ...chars])).outline(1)).toEqual(path);
});

it.each([0, 532])('ignores a damaged PFB trailer of declared size %i', size => {
  const segment = (kind: number, data: number[]) => [128, kind, ...long(data.length).reverse(), ...data];
  const bytes = [...segment(1, body), ...segment(2, chars), 128, 1, ...long(size).reverse(), ...text('0000')];
  expect(openFont(Uint8Array.from(bytes)).outline(1)).toEqual(path);
});

function index(data: number[]) {
  return [0, 1, 1, 1, data.length + 1, ...data];
}

function cff(extra: number[], tail: number[] = [], chars = index(line)) {
  const header = [1, 0, 4, 1, ...index([65])];
  const start = header.length + extra.length + 11;
  return Uint8Array.from([...header, ...index([...extra, ...numbers(start), 17]), ...zeros(4), ...chars, ...tail]);
}

it('ignores an empty CFF underline operand', () => {
  expect(openFont(cff([30, 255, 12, 3])).outline(0)).toEqual(path);
});

it('keeps widths following malformed BlueValues and BlueScale', () => {
  const hints = [30, 0xfc, 3, 0x4f, 6, 30, 0xc0, 0x4f, 12, 9, ...numbers(72), 20];
  const font = openFont(cff([...numbers(hints.length, 35), 18], hints));
  expect(font.advance(0)).toBe(72);
  expect(font.outline(0)).toEqual(path);
});

it('includes .notdef when the first FDSelect range starts at one', () => {
  const dict = [...numbers(0, 1, 0), 12, 30, ...numbers(45), 12, 36, ...numbers(50), 12, 37];
  const chars = [0, 2, 1, 1, 2, 8, 14, ...line];
  const font = openFont(cff(dict, [...index([]), 3, 0, 1, 0, 1, 0, 0, 2], chars));
  expect(font.outline(1)).toEqual(path);
});

it.each([false, true])('recovers long loca with shifted tables = %s', shifted => {
  const glyph = [0, 1, 0, 10, 0, 20, 0, 40, 0, 20, 0, 1, 0, 0, 55, 51, 10, 30, 20, 0];
  const head = [...long(65536), ...zeros(8), ...long(0x5f0f3cf5), 0, 0, ...word(2048),
    ...zeros(30), ...word(shifted ? 1 : 256), 0, 0];
  const bytes = sfnt('true', {
    glyf: [...glyph, 0, ...glyph], loca: [...long(0), ...long(21), ...long(41)],
    maxp: [...long(65536), ...word(2)], head,
  });
  const data = shifted ? Uint8Array.from([...bytes.slice(0, 96), ...bytes.slice(97)]) : bytes;
  const font = openFont(data);
  expect(font.matrix[0]).toBe(1 / 2048);
  expect(font.outline(0)).toEqual(path);
  expect(font.outline(1)).toEqual(path);
});

it('retains the space width before a trailing zero pair and reserved operator', () => {
  const bytes = [...body, ...text('/CharStrings 1 dict dup begin /space 8 RD '), ...numbers(0, 278), 13, 139, 139, 15, 14];
  const font = openFont(Uint8Array.from(bytes));
  expect(font.outline(1)).toEqual([]);
  expect(font.advance(1)).toBe(278);
});
