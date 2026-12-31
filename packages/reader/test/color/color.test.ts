import { expect, it } from 'vitest';
import { guessedColorSpace, makeColorSpace } from '../../src/color.js';
import { PdfFile } from '../../src/file.js';
import { pdf } from '../helpers/pdf.js';
import { PdfString, Stream, type PdfValue } from '../../src/objects.js';
import { dict, exponential, name, program, read } from './helpers.js';

const color = (v: PdfValue) => makeColorSpace(v, undefined, read);
const d50 = [0.96422, 1, 0.82521];
const lab = [name('Lab'), dict({ WhitePoint: d50 })];

it.each([
  [[0, 0, 0, 0], [255, 255, 255]], [[1, 0, 0, 0], [0, 174, 239]],
  [[0, 1, 0, 0], [236, 0, 140]], [[0, 0, 1, 0], [255, 242, 0]],
  [[0, 0, 0, 1], [35, 31, 32]], [[1, 1, 0, 0], [46, 49, 146]],
  [[0, 1, 1, 0], [237, 28, 36]], [[1, 0, 1, 0], [0, 166, 81]],
  [[1, 1, 1, 1], [0, 0, 0]],
])('matches the coated press anchor %j', (values, expected) => {
  expect(color(name('DeviceCMYK')).rgb(values)).toEqual(expected);
});

it('keeps black ramps monotone and continuous between anchors', () => {
  const space = color(name('DeviceCMYK'));
  expect(space.initial).toEqual([0, 0, 0, 1]);
  for (const inks of [[0, 0, 0], [0.3, 0.55, 0.1], [1, 0, 0], [1, 1, 1]]) {
    let previous = space.rgb([...inks, 0]);
    for (let k = 1; k <= 255; k++) {
      const next = space.rgb([...inks, k / 255]);
      expect(next.every((v, i) => v <= previous[i]! && previous[i]! - v <= 1)).toBe(true);
      previous = next;
    }
  }
});

it('decodes interleaved CMYK consistently with individual RGB conversions', () => {
  const space = color(name('DeviceCMYK'));
  const samples = Uint8Array.of(0, 255, 0, 255, 0, 255, 0, 255, 128, 200, 13, 245);
  const out = new Uint8ClampedArray(12);
  space.fill(samples, 8, [1, 0, 1, 0, 1, 0, 1, 0], out);
  expect([...out]).toEqual([0, 166, 81, 255, 0, 166, 81, 255,
    ...space.rgb([127 / 255, 55 / 255, 242 / 255, 10 / 255]), 255]);
});

it('handles 16-bit samples, clipping and inverted Decode', () => {
  const out = new Uint8ClampedArray(8);
  color(name('DeviceRGB')).fill(Uint16Array.of(0, 32768, 65535, 65535, 0, 0), 16,
    [1, 0, 0, 1, -1, 2], out);
  expect([...out]).toEqual([255, 128, 255, 255, 0, 0, 0, 255]);
  color(name('G')).fill(Uint8Array.of(3, 1), 2, [1, 0], out);
  expect([...out]).toEqual([0, 0, 0, 255, 170, 170, 170, 255]);
});

it('adapts D50 Lab neutrals and sRGB red to D65', () => {
  const space = color(lab);
  expect(space.decode(8)).toEqual([0, 100, -100, 100, -100, 100]);
  expect(space.rgb([50, 0, 0])).toEqual([119, 119, 119]);
  expect(space.rgb([100, 0, 0])).toEqual([255, 255, 255]);
  expect(space.rgb([54.29, 80.81, 69.89])).toEqual([255, 0, 0]);
});

it('uses CalRGB columns and gamma before adaptation', () => {
  const space = color([name('CalRGB'), dict({ WhitePoint: d50, Gamma: [2, 2, 2],
    Matrix: [0.4360747, 0.2225045, 0.0139322, 0.3850649, 0.7168786, 0.0971045,
      0.1430804, 0.0606169, 0.7141733] })]);
  expect(space.rgb([1, 0, 0])).toEqual([255, 0, 0]);
  expect(space.rgb([0.5, 0.5, 0.5])).toEqual([137, 137, 137]);
});

it('resolves resources and defaults, including ICC device alternates', () => {
  const profile = new Stream(dict({ N: 3, Alternate: name('DeviceRGB') }), new Uint8Array());
  const resources = dict({ ColorSpace: dict({ Alias: name('DeviceGray'),
    DefaultGray: [name('CalGray'), dict({ WhitePoint: d50, Gamma: 2 })],
    DefaultRGB: [name('ICCBased'), profile] }) });
  const gray = makeColorSpace(name('Alias'), resources, read);
  expect(gray.name).toBe('CalGray');
  expect(gray.rgb([0.5])).toEqual([137, 137, 137]);
  const rgb = makeColorSpace(name('DeviceRGB'), resources, read);
  expect(rgb.name).toBe('ICCBased');
  expect(rgb.rgb([0, 1, 0])).toEqual([0, 255, 0]);
});

it('uses an ICC Lab alternate and its ranges without decoding the profile', () => {
  const profile = new Stream(dict({ N: 3, Alternate: lab }), Uint8Array.of(5));
  const space = makeColorSpace([name('ICCBased'), profile], undefined, () => { throw new Error(); });
  expect(space.rgb([50, 0, 0])).toEqual([119, 119, 119]);
  expect(space.decode(8)).toEqual(color(lab).decode(8));
});

it('uses the sample maximum for Indexed Decode and clips to hival after rounding', () => {
  const palette = new PdfString(Uint8Array.of(255, 0, 0, 0, 0, 255));
  const space = color([name('Indexed'), name('DeviceRGB'), 1, palette]);
  expect(space.base?.name).toBe('DeviceRGB');
  expect(space.decode(4)).toEqual([0, 15]);
  expect(space.rgb([0.5])).toEqual([0, 0, 255]);
  const out = new Uint8ClampedArray(12);
  space.fill(Uint8Array.of(0, 1, 15), 4, undefined, out);
  expect([...out]).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255]);
});

it('takes the colours a short palette lacks as black', () => {
  const space = color([name('Indexed'), name('DeviceRGB'), 255, new PdfString(Uint8Array.of(255, 0, 0, 9))]);
  expect(space.rgb([0])).toEqual([255, 0, 0]);
  expect(space.rgb([200])).toEqual([0, 0, 0]);
});

it('scales lookup stream bytes into the base component ranges', () => {
  const base = [name('Lab'), dict({ WhitePoint: d50, Range: [-128, 127, -128, 127] })];
  const lookup = new Stream(dict({}), Uint8Array.of(255, 128, 128));
  expect(color([name('Indexed'), base, 0, lookup]).rgb([0])).toEqual([255, 255, 255]);
});

it('distinguishes All, None and ordinary spot colours', () => {
  const tint = exponential(1, [1, 1, 1], [1, 0, 0]);
  const spot = (n: string) => color([name('Separation'), name(n), name('DeviceRGB'), tint]);
  expect(spot('All').rgb([1])).toEqual([0, 0, 0]);
  expect(spot('None').nonMarking).toBe(true);
  expect(spot('Red').rgb([0.5])).toEqual([255, 128, 128]);
  expect(spot('Red').initial).toEqual([1]);
});

it('passes mixed None tints through and marks all-None DeviceN as non-painting', () => {
  const transform = program('{ 0 }', [0, 1, 0, 1], [0, 1, 0, 1, 0, 1]);
  const dn = (n: string) => color([name('DeviceN'), [name('None'), name(n)], name('DeviceRGB'), transform]);
  expect(dn('Green').rgb([0.5, 1])).toEqual([128, 255, 0]);
  expect(dn('None').nonMarking).toBe(true);
});

it('retains an uncoloured pattern base and rejects bare pattern RGB', () => {
  expect(color([name('Pattern'), name('DeviceGray')]).rgb([1])).toEqual([255, 255, 255]);
  expect(() => color(name('Pattern')).rgb([])).toThrow(/not supported/);
});

it('rejects missing and recursive spaces and invalid parameters', () => {
  const resources = dict({ ColorSpace: dict({ A: name('B'), B: name('A') }) });
  expect(() => makeColorSpace(name('A'), resources, read)).toThrow(/^color:/);
  expect(() => color(name('Missing'))).toThrow(/^color:/);
  expect(() => color([name('Indexed'), name('RGB'), -1, new PdfString(Uint8Array.of(1))])).toThrow(/^color:/);
  expect(() => color([name('Lab'), dict({ WhitePoint: [0, 1, 0] })])).toThrow(/^color:/);
  const space = color(name('DeviceGray'));
  expect(() => space.fill(Uint8Array.of(4), 2, undefined, new Uint8ClampedArray(4))).toThrow(/^color:/);
  expect(() => space.decode(100)).toThrow(/not supported/);
});

it('follows references inside a spot colour\'s alternate', () => {
  // [/Separation /Black 6 0 R 8 0 R] with 6 0 obj [/ICCBased 7 0 R], as Acrobat writes it.
  const file = new PdfFile(pdf({ replace: {
    3: '<< /Type /Page /Parent 2 0 R /Resources << /ColorSpace << /Cs8 5 0 R >> >> >>',
    5: '[/Separation /Black 6 0 R 8 0 R]',
    6: '[/ICCBased 7 0 R]',
    7: '<< /N 3 /Alternate /DeviceRGB /Length 0 >>\nstream\n\nendstream',
    8: '<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0 0 0] /N 1 >>',
  } }));
  const resources = file.pages[0]!.resources;
  const black = makeColorSpace(name('Cs8'), resources, file.data);
  expect(black.rgb([1])).toEqual([0, 0, 0]);
  expect(black.rgb([0])).toEqual([255, 255, 255]);
});

it('guesses an unreadable colour so that full ink stays dark', () => {
  const spot = guessedColorSpace([name('Separation'), name('Black'), null, null]);
  expect(spot.rgb([1])).toEqual([0, 0, 0]);
  expect(spot.rgb([0])).toEqual([255, 255, 255]);
  const other = guessedColorSpace([name('ICCBased'), null]);
  expect(other.rgb([1, 0, 0])).toEqual([255, 0, 0]);
  expect(other.rgb([])).toEqual([0, 0, 0]);
  expect(other.rgb([1, 1])).toEqual([0, 0, 0]);
});
