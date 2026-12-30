import { expect, it } from 'vitest';
import { openFont } from '../../src/fonts/index.js';
import { long, mapping, numbers as num, sfnt, text, word, zeros } from './fixtures.js';

function index(items: number[][]) {
  if (!items.length) return [0, 0];
  const offsets = [1];
  for (const item of items) offsets.push(offsets[offsets.length - 1]! + item.length);
  return [...word(items.length), 2, ...offsets.flatMap(word), ...items.flat()];
}

const integer = (n: number) => [29, ...long(n)];
const line = [...num(10, 20), 21, ...num(30), 6, 14];
const path = [0, 10, 20, 1, 40, 20, 3];

interface Options {
  charset?: number | number[];
  encoding?: number | number[];
  local?: number[][];
  global?: number[][];
  fd?: number;
}

function cff(glyphs: number[][], options: Options = {}) {
  const header = [1, 0, 4, 4, ...index([text('Sample')])];
  const strings = index([text('custom')]);
  const global = index(options.global ?? []);
  const body: number[] = [];
  // Fixed-size offsets let us measure the Top DICT before laying out its targets.
  function layout(start: number) {
    body.length = 0;
    function append(data: number[]) {
      const at = start + body.length;
      for (const b of data) body.push(b);
      return at;
    }
    function privateDict(width: number, subrs: number[][]) {
      const data = [...num(width), 20, ...num(400), 21];
      data.push(...integer(data.length + 6), 19);
      const offset = append(data);
      append(index(subrs));
      return [...integer(data.length), ...integer(offset), 18];
    }
    const chars = append(index([[14], ...glyphs]));
    const charset = options.charset ?? 0;
    const encoding = options.encoding ?? 0;
    const dict = [
      ...integer(chars), 17,
      ...integer(typeof charset === 'number' ? charset : append(charset)), 15,
      ...integer(typeof encoding === 'number' ? encoding : append(encoding)), 16,
    ];
    if (options.fd === undefined) dict.push(...privateDict(600, options.local ?? []));
    else {
      const fd0 = privateDict(500, [[...num(3), 6, 11]]);
      const fd1 = [...num(2, 0, 0, 3, 7, -8), 12, 7, ...privateDict(700, [[...num(9), 6, 11]])];
      const array = append(index([fd0, fd1]));
      const select = append(options.fd === 0 ? [0, 0, 0, 1] : [3, 0, 2, 0, 0, 0, 0, 2, 1, 0, 3]);
      dict.push(...num(0, 1, 0), 12, 30, ...integer(array), 12, 36, ...integer(select), 12, 37);
    }
    return index([dict]);
  }
  const size = header.length + layout(0).length + strings.length + global.length;
  return Uint8Array.from(header.concat(layout(size), strings, global, body));
}

it('reads the 147-byte font from Adobe TN 5176 Appendix D', () => {
  const data = Buffer.from([
    '0100040100010101134142434445462b', '54696d65732d526f6d616e000101011f',
    'f81b00f81c02f81d03f819041c6f000d', 'fb3cfb6efa7cfa1605e911b8f1120003',
    '01010813183030312e30303754696d65', '7320526f6d616e54696d657300000002',
    '010102030e0e7d99f92a99fb7695f773', '8b06f79a93fc7c8c077d99f85695f75e',
    '9908fb6e8cf87393f7108b09a70adf0b', 'f78e14',
  ].join(''), 'hex');
  const f = openFont(data);
  expect(f.glyphCount).toBe(2);
  expect(f.builtIn(32)).toBe(1);
  expect(f.nameOf(1)).toBe('space');
  expect(f.advance(1)).toBe(250);
  expect(f.outline(1)).toEqual([]);
});

it('uses CFF names, custom ranges and supplements inside OTTO', () => {
  const data = cff([line, line, line], {
    charset: [0, 0, 34, 0, 35, ...word(391)],
    encoding: [129, 1, 97, 2, 1, 44, ...word(391)],
  });
  const f = openFont(sfnt('OTTO', {
    'CFF ': [...data], cmap: mapping([3, 1, [0, 6, 0, 12, 0, 0, 0, 65, 0, 1, 0, 2]]),
  }));
  expect([97, 98, 99, 44].map(f.builtIn)).toEqual([1, 2, 3, 3]);
  expect(f.byUnicode(65)).toBe(2);
  expect(f.byName('custom')).toBe(3);
  expect(f.byCid(2)).toBe(2);
  expect(f.outline(3)).toEqual(path);
});

it('maps predefined Expert and Expert Subset charsets', () => {
  const expert = openFont(cff([line, line, line], { charset: 1, encoding: 1 }));
  expect(expert.nameOf(2)).toBe('exclamsmall');
  expect(expert.builtIn(34)).toBe(3);
  const subset = openFont(cff([line, line], { charset: 2, encoding: 1 }));
  expect(subset.builtIn(36)).toBe(2);
  expect(subset.nameOf(2)).toBe('dollaroldstyle');
});

it('combines a format 2 charset with a format 0 custom encoding', () => {
  const f = openFont(cff([line, line], { charset: [2, 0, 34, 0, 1], encoding: [0, 2, 99, 30] }));
  expect(f.nameOf(f.builtIn(30))).toBe('B');
});

it.each([0, 3])('selects local subrs, widths and matrices with FDSelect %i', fd => {
  const g = [...num(10, 20), 21, ...num(-107), 10, 14];
  const f = openFont(cff([g, g], { fd, charset: [1, ...word(900), 1] }));
  expect(f.isCid).toBe(true);
  expect(f.byCid(901)).toBe(2);
  expect(f.byCid(1)).toBe(0);
  expect(f.nameOf(2)).toBeUndefined();
  expect(f.builtIn(32)).toBe(0);
  expect(f.outline(1)).toEqual([0, 10, 20, 1, 13, 20, 3]);
  expect(f.outline(2)).toEqual([0, 27, 52, 1, 45, 52, 3]);
  expect(f.advance(1)).toBe(500);
  expect(f.advance(2)).toBe(700);
});

it('counts implicit vertical stems and masks across subroutine calls', () => {
  const g = [...num(123, ...zeros(16)), 18, ...num(-107), 29, 20, 14, 14, ...line];
  const f = openFont(cff([g], {
    global: [[...num(-107), 10, 11]], local: [[...num(2, 3), 19, 255, 14, 11]],
  }));
  expect(f.advance(1)).toBe(523);
  expect(f.outline(1)).toEqual(path);
});

it('adjusts bias at 1240 subroutines and ends the glyph in a subroutine', () => {
  const f = openFont(cff([[...num(-1131), 10]], {
    local: [line, ...Array.from({ length: 1239 }, () => [11])],
  }));
  expect(f.outline(1)).toEqual(path);
  expect(f.advance(1)).toBe(600);
});

it('composes endchar accents using StandardEncoding independently of builtIn', () => {
  const f = openFont(cff([line, line, [...num(-10, 4, 5, 65, 194), 14]], {
    charset: [0, 0, 34, 0, 125, 0, 171], encoding: [0, 0],
  }));
  expect(f.advance(3)).toBe(390);
  expect(f.outline(3)).toEqual([...path, 0, 14, 25, 1, 44, 25, 3]);
});

it.each([
  [26, [1, 2, 3, 4, 5], [2, 1, 2, 4, 6, 4, 11]],
  [27, [1, 2, 3, 4, 5], [2, 2, 1, 5, 5, 10, 5]],
  [30, [1, 2, 3, 4, 5], [2, 0, 1, 2, 4, 6, 9]],
  [31, [1, 2, 3, 4, 5, 6, 7, 8, 9], [2, 1, 0, 3, 3, 3, 7, 2, 3, 12, 9, 19, 17, 28]],
  [24, [1, 2, 3, 4, 5, 6, 7, 8], [2, 1, 2, 4, 6, 9, 12, 1, 16, 20]],
  [25, [1, 2, 3, 4, 5, 6, 7, 8], [1, 1, 2, 2, 4, 6, 9, 12, 16, 20]],
] as const)('draws operator %i', (op, args, expected) => {
  const f = openFont(cff([[139, 22, ...num(...args), op, 14]]));
  expect(f.outline(1)).toEqual([0, 0, 0, ...expected, 3]);
});

it.each([
  [34, [1, 2, 3, 4, 5, 6, 7], 25, 0],
  [35, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 50], 36, 42],
  [36, [1, 2, 3, 4, 5, 6, 7, 8, 9], 31, 0],
  [37, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 0, 41],
] as const)('draws two curves for flex escape %i', (op, args, x, y) => {
  const f = openFont(cff([[139, 22, ...num(...args), 12, op, 14]]));
  const p = f.outline(1);
  expect(p).toHaveLength(18);
  expect(p.slice(-3)).toEqual([x, y, 3]);
});

it('shares transient storage across calls and evaluates arithmetic, roll and ifelse', () => {
  const g = [
    ...num(25), 12, 26, ...num(3), 12, 20, ...num(-107), 10,
    ...num(2), 12, 24, ...num(8, 9, 2, 1), 12, 30, 12, 11, 12, 10,
    ...num(10, 20, 0, 1), 12, 22, 21, 255, ...long(98304), 6, 14,
  ];
  const f = openFont(cff([g], { local: [[...num(3), 12, 21, 11]] }));
  expect(f.outline(1)).toEqual([0, 11, 10, 1, 12.5, 10, 3]);
});

it('keeps random in (0, 1] and reuses a cached result', () => {
  const f = openFont(cff([[139, 22, 12, 23, 6, 14]]));
  const value = f.outline(1)[4]!;
  expect(value).toBeGreaterThan(0);
  expect(value).toBeLessThanOrEqual(1);
  expect(f.outline(1)[4]).toBe(value);
});

it('bounds corrupt indexes, recursion, stack underflow and truncated masks', () => {
  const call = [...num(-107), 10];
  const f = openFont(cff([call, [12, 27], [139, 139, 19], [12, 99]], { local: [call] }));
  for (let i = 1; i <= 3; i++) expect(f.outline(i)).toEqual([]);
  expect(() => f.outline(4)).toThrow(/^fonts: .*not supported/);
  const data = cff([line]);
  data[9] = 255;
  expect(() => openFont(data)).toThrow(/^fonts:/);
});
