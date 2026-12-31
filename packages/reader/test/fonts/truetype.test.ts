import { expect, it } from 'vitest';
import { openFont } from '../../src/fonts/index.js';
import { long, mapping, sfnt, text, word, zeros } from './fixtures.js';

function font(glyphs: number[][], extra: Record<string, number[]> = {}, wide = false) {
  const data: number[] = [];
  const loca: number[] = [];
  for (const glyph of [[], ...glyphs, []]) {
    loca.push(...(wide ? long(data.length) : word(data.length / 2)));
    data.push(...glyph);
    if (data.length % 2) data.push(0);
  }
  return sfnt(wide ? 'true' : '\x00\x01\0\0', {
    head: [...zeros(18), ...word(2048), ...zeros(30), ...word(+wide)],
    maxp: [...long(65536), ...word(glyphs.length + 1)],
    glyf: data, loca, ...extra,
  }, wide);
}

function simple(flags: number[], xs: number[], ys: number[]) {
  return [0, 1, ...zeros(8), ...word(xs.length - 1), 0, 1, 255, ...flags,
    ...xs.flatMap(word), ...ys.flatMap(word)];
}

const triangle = simple([73, 2], [10, 30, -30], [0, 0, 30]);
const composite = (...args: number[]) => [255, 255, ...zeros(8), ...args];
const trianglePath = [0, 10, 0, 1, 40, 0, 1, 10, 30, 3];

it.each([false, true])('reads overlapping repeated flags with long loca = %s', wide => {
  const f = openFont(font([triangle], {}, wide));
  expect(f.matrix[0]).toBe(1 / 2048);
  expect(f.outline(1)).toEqual(trianglePath);
  f.outline(1).pop();
  expect(f.outline(1)).toEqual(trianglePath);
  expect(f.byCid(1)).toBe(1);
  expect(f.byUnicode(65)).toBe(0);
  expect(f.advance(1)).toBeUndefined();
  expect(f.nameOf(1)).toBeUndefined();
  expect(f.hasSymbolCmap).toBe(false);
  for (const id of [0, -1, 0.5, NaN, 2, Infinity]) expect(f.outline(id)).toEqual([]);
});

it('reads signed short deltas and same-coordinate flags', () => {
  const g = [0, 1, ...zeros(8), 0, 2, 0, 0, 51, 23, 39, 10, 5, 7, 3, 8];
  expect(openFont(font([g])).outline(1)).toEqual([0, 10, 0, 1, 15, -3, 1, 8, 5, 3]);
});

it('inserts implied points and raises the closing quadratic', () => {
  const g = simple([8, 1], [0, 12], [0, 12]);
  expect(openFont(font([g])).outline(1)).toEqual([
    0, 6, 6, 2, 2, 2, 2, 2, 6, 6, 2, 10, 10, 10, 10, 6, 6, 3,
  ]);
});

it('aligns transformed points, uses component metrics and skips trailing instructions', () => {
  const g = composite(...word(0x0222), 0, 1, 255, 3,
    ...word(0x0181), 0, 1, ...word(1), ...word(2),
    ...word(0), ...word(16384), ...word(-16384), ...word(0), 0, 2, 54, 55);
  const f = openFont(font([triangle, g], {
    hhea: [...zeros(34), 0, 3],
    hmtx: [0, 0, 0, 0, ...word(500), 0, 0, ...word(600), 0, 0],
  }));
  expect(f.advance(2)).toBe(500);
  expect(f.outline(2)).toEqual([
    0, 9, 3, 1, 39, 3, 1, 9, 33, 3,
    0, 69, 3, 1, 69, 33, 1, 39, 3, 3,
  ]);
});

it('applies rounded scaled and explicit unscaled offsets to nested composites', () => {
  const g = composite(...word(0x080e), 0, 1, 3, 3, ...word(8192));
  const nested = composite(...word(0x1043), 0, 2, ...word(-1000), 0, 1, ...word(8192), ...word(4096));
  const f = openFont(font([triangle, g, nested]));
  expect(f.outline(2)).toEqual([0, 7, 2, 1, 22, 2, 1, 7, 17, 3]);
  expect(f.outline(3).slice(0, 3)).toEqual([0, -996.5, 1.5]);
});

it('uses the last available width and tolerates damaged optional tables', () => {
  const f = openFont(font([triangle, []], {
    hhea: [...zeros(34), 0, 3], hmtx: [0, 0, 0, 0, ...word(333)],
    cmap: [0, 0, 0, 1, 0, 3, 0, 1, ...long(9999)], post: [0, 2, 0, 0],
  }));
  expect(f.advance(2)).toBe(333);
  expect(f.byUnicode(1)).toBe(0);
  expect(f.outline(1)).toEqual(trianglePath);
  expect(f.byName('A')).toBe(0);
});

it('looks up standard, custom and absent post names', () => {
  const post = (version: number, tail: number[] = []) =>
    openFont(font([[], [], []], { post: [0, version, ...zeros(30), ...tail] }));
  expect(post(1).nameOf(3)).toBe('space');
  const f = post(2, [0, 4, 0, 0, 0, 36, ...word(259), ...word(258), 1, 88, 2, 89, 90]);
  expect(f.nameOf(1)).toBe('A');
  expect(f.byName('YZ')).toBe(2);
  expect(f.nameOf(3)).toBe('X');
  expect(post(3).nameOf(0)).toBeUndefined();
});

const six = (code: number, id: number) => [0, 6, 0, 12, 0, 0, ...word(code), 0, 1, ...word(id)];
function twelve(code: number, id: number) {
  return [0, 12, 0, 0, ...[28, 0, 1, code, code, id].flatMap(long)];
}

it('prioritizes Unicode maps and falls back from shifted symbol to Mac codes', () => {
  const mac = [0, 0, 1, 6, 0, 0, ...zeros(256)];
  mac[6 + 67] = 2;
  const cmap = mapping([3, 1, six(65, 3)], [0, 3, six(65, 2)], [3, 10, twelve(65, 1)],
    [0, 4, twelve(0x10001, 3)], [3, 0, six(0xf142, 3)], [1, 0, mac]);
  const f = openFont(font([[], [], []], { cmap }));
  expect(f.byUnicode(65)).toBe(1);
  expect(f.byUnicode(65537)).toBe(3);
  expect(f.bySymbolCode(66)).toBe(3);
  expect(f.hasSymbolCmap).toBe(true);
  expect(f.bySymbolCode(67)).toBe(2);
  expect(f.byMacCode(67)).toBe(2);
  expect(f.bySymbolCode(-1)).toBe(0);
});

it('resolves cmap 4 relative offsets, deltas and zero entries', () => {
  const four = [4, 44, 0, 6, 4, 1, 2, 65, 67, 65535, 0, 65, 66, 65535, -64, 1, 1, 0, 4, 0, 1, 0].flatMap(word);
  const f = openFont(font([[], []], { cmap: mapping([3, 1, four]) }));
  expect([65, 66, 67, 68].map(f.byUnicode)).toEqual([1, 2, 0, 0]);
});

it('supports single and double byte format 2 keys', () => {
  const keys = zeros(256);
  keys[129] = 8;
  const two = [2, 538, 0, ...keys, 65, 1, 0, 10, 64, 1, 1, 4, 1, 1].flatMap(word);
  const f = openFont(font([[], []], { cmap: mapping([3, 1, two]) }));
  expect([65, 129, 0x8140, 0x8240].map(f.byUnicode)).toEqual([1, 0, 2, 0]);
});

it('stops cyclic references, damaged flags and invalid point matches', () => {
  const f = openFont(font([composite(0, 2, 0, 1, 0, 0), simple([9, 255], [1], [1]),
    composite(0, 0, 0, 4, 9, 0), triangle]));
  for (const gid of [1, 2, 3]) expect(f.outline(gid)).toEqual([]);
  expect(f.outline(4)).toEqual(trianglePath);
});

it('rejects missing required tables and unsupported wrappers explicitly', () => {
  expect(() => openFont(sfnt('true', {}))).toThrow(/^fonts:/);
  expect(() => openFont(Uint8Array.from(text('wOFF')))).toThrow(/^fonts: .*not supported/);
  expect(() => openFont(sfnt('OTTO', { CFF2: [] }))).toThrow(/CFF2 not supported/);
});
