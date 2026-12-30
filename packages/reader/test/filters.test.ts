import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { ascii85, asciiHex, runLength, unfilter } from '../src/filters.js';
import { Dict, Stream } from '../src/objects.js';
import { Parser } from '../src/parser.js';
import { bytes } from './helpers/pdf.js';

function decode(filter: string, raw: Uint8Array, parms = '') {
  const dict = new Parser(bytes(`<< /Filter ${filter} ${parms} >>`)).value() as Dict;
  return [...unfilter(new Stream(dict, raw)).bytes];
}

it('expands z and stops ASCII85 at the terminator', () => {
  expect([...ascii85(bytes('z 87cURDZ~>z'))]).toEqual([0, 0, 0, 0, ...bytes('Hello')]);
});

it('pads an odd ASCIIHex digit', () => {
  expect([...asciiHex(bytes('a b F>01'))]).toEqual([171, 240]);
});

it('mixes literal and repeated runs before the end marker', () => {
  expect([...runLength(Uint8Array.of(1, 4, 5, 254, 6, 128, 0, 8))]).toEqual([4, 5, 6, 6, 6]);
});

it('keeps a literal run that needs a larger buffer', () => {
  expect([...runLength(Uint8Array.of(193, 7, 0, 9))]).toEqual([...Array(64).fill(7), 9]);
});

it('applies filters and their parameters in order', () => {
  const data = bytes(deflateSync(Uint8Array.of(3, 2)).toString('hex'));
  expect(decode('[/AHx /Fl]', data, '/DecodeParms [null << /Predictor 2 /Columns 2 >>]')).toEqual([3, 5]);
});

it.each([0, 1])('changes LZW code width at the EarlyChange %i boundary', (early) => {
  const code = (n: number, width: number) => n.toString(2).padStart(width, '0');
  const count = 255 - early;
  const bits = code(256, 9) + code(65, 9).repeat(count) + code(258, 10) + code(66, 10) + code(257, 10);
  const raw = Uint8Array.from((bits + '0000000').match(/.{8}/g)!, (s) => parseInt(s, 2));
  expect(decode('/LZWDecode', raw, `/DecodeParms << /EarlyChange ${early} >>`)).toEqual([...Array(count + 2).fill(65), 66]);
});

function predict(data: number[], predictor: number, columns: number, bits = 8, colors = 1) {
  return decode('/FlateDecode', deflateSync(Uint8Array.from(data)),
    `/DecodeParms << /Predictor ${predictor} /Columns ${columns} /BitsPerComponent ${bits} /Colors ${colors} >>`);
}

it.each([
  [0, [2, 3]], [1, [2, 5]], [2, [12, 23]], [3, [7, 16]], [4, [12, 23]],
] as const)('undoes PNG row filter %i', (type, row) => {
  expect(predict([0, 10, 20, type, 2, 3], 15, 2)).toEqual([10, 20, ...row]);
});

it('rounds the PNG pixel stride up for packed components', () => {
  expect(predict([1, 10, 20, 5], 15, 2, 4, 3)).toEqual([10, 20, 15]);
});

it('decodes a short PNG row without allocating the declared row size', () => {
  expect(predict([0, 1], 15, 1 << 24, 16, 64)).toEqual([1]);
});

it.each([
  [1, [0xe0], [0xa0]], [2, [0x54], [0x6c]], [4, [0x12, 0x30], [0x13, 0x60]],
  [8, [250, 10, 1], [250, 4, 5]], [16, [0, 255, 0, 1, 0, 2], [0, 255, 1, 0, 1, 2]],
] as const)('undoes TIFF differences for %i-bit samples', (bits, data, expected) => {
  expect(predict([...data], 2, 3, bits)).toEqual(expected);
});
