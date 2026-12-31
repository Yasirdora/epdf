import { expect, it } from 'vitest';
import { makeShading } from '../../src/shading.js';
import { Stream, type PdfValue } from '../../src/objects.js';
import { Bits, dict, exponential, name, program, read } from './helpers.js';

const gray = name('DeviceGray');

it('keeps function coordinates independent of the shading matrix', () => {
  const fn = program('{ 0 }', [0, 1, 0, 1], [0, 1, 0, 1, 0, 1]);
  const matrix = [1, 0, 0, 2, 3, 4];
  const input = dict({ ShadingType: 1, ColorSpace: name('DeviceRGB'), Matrix: matrix,
    Function: fn, Background: [0, 0, 1], BBox: [0, 0, 3, 3] });
  const { paint, background, bbox } = makeShading(input, undefined, read);
  expect(background).toEqual([0, 0, 255]);
  expect(bbox).toEqual([0, 0, 3, 3]);
  if (paint.kind !== 'function') throw new Error();
  expect(paint.domain).toEqual([0, 1, 0, 1]);
  expect(paint.matrix).toEqual(matrix);
  expect(paint.at(0.5, 1)).toEqual([128, 255, 0]);
});

it('splits an axial gradient on either side of a narrow stitched band', () => {
  const white = exponential(1, [1], [1]);
  const black = exponential(1, [0], [0]);
  const fn = dict({ FunctionType: 3, Domain: [0, 1], Bounds: [0.3131, 0.3132],
    Functions: [black, white, black], Encode: [0, 1, 0, 1, 0, 1] });
  const d = dict({ ShadingType: 2, Coords: [1, 2, 3, 4], ColorSpace: gray, Function: fn });
  const { paint } = makeShading(d, undefined, read);
  if (paint.kind !== 'axial') throw new Error();
  expect(paint.from).toEqual([1, 2]);
  expect(paint.to).toEqual([3, 4]);
  expect(paint.extend).toEqual([false, false]);
  const i = paint.stops.findIndex(([t]) => t === 0.3131);
  expect(paint.stops[i]![1]).toBe('#ffffff');
  expect(paint.stops[i - 1]![1]).toBe('#000000');
  expect(0.3131 - paint.stops[i - 1]![0]).toBeLessThan(1e-6);
  expect(paint.stops).toContainEqual([0.3132, '#000000']);
});

it('follows nonlinear radial colours in a reversed domain', () => {
  const d = dict({ ShadingType: 3, ColorSpace: name('DeviceRGB'), Domain: [1, 0],
    Coords: [3, 5, 0, 4, 5, 6], Extend: [true, false],
    Function: [exponential(2), exponential(), exponential(1, [1], [0])] });
  const { paint } = makeShading(d, undefined, read);
  if (paint.kind !== 'radial') throw new Error();
  expect(paint.extend).toEqual([true, false]);
  expect(paint.from).toEqual([3, 5, 0]);
  expect(paint.to).toEqual([4, 5, 6]);
  expect(paint.stops[0]).toEqual([0, '#ffff00']);
  expect(paint.stops).toContainEqual([0.5, '#408080']);
  expect(paint.stops[paint.stops.length - 1]).toEqual([1, '#0000ff']);
});

function mesh(type: number, bytes: Uint8Array, extra: Record<string, PdfValue> = {}) {
  const d = dict({ ShadingType: type, ColorSpace: gray, BitsPerCoordinate: 8, BitsPerComponent: 8,
    BitsPerFlag: 8, Decode: [0, 255, 0, 255, 0, 1], ...extra });
  const { paint } = makeShading(new Stream(d, bytes), undefined, read);
  if (paint.kind !== 'mesh') throw new Error();
  return paint;
}

it('aligns type 4 vertices, ignores unused flags, and reuses both possible edges', () => {
  const bits = new Bits();
  for (const [flag, x, y] of [[0, 0, 0], [3, 15, 0], [3, 0, 15], [1, 15, 15], [2, 15, 7]] as const) {
    bits.write(flag, 2).write(x, 4).write(y, 4).write(1, 1).align();
  }
  bits.write(0, 2).write(0, 4);
  const m = mesh(4, bits.bytes(), { BitsPerFlag: 2, BitsPerCoordinate: 4, BitsPerComponent: 1,
    Decode: [0, 15, 0, 15, 0, 1] });
  expect([...m.triangles]).toEqual([0, 0, 15, 0, 0, 15, 15, 0, 0, 15, 15, 15, 15, 0, 15, 15, 15, 7]);
  expect(m.colors.every(v => v === 255)).toBe(true);
});

it('reads unsigned 32-bit coordinates, splits the type 5 lattice on the specified diagonal and drops a partial row', () => {
  const bits = new Bits();
  for (const [x, y, t] of [[0, 0, 0], [1, 0, 128], [0, 1, 255], [1, 1, 0], [1, 1, 0]] as const) {
    bits.write(x * 0xffffffff, 32).write(y * 0xffffffff, 32).write(t, 8);
  }
  const m = mesh(5, bits.bytes(), { BitsPerCoordinate: 32, VerticesPerRow: 2,
    Decode: [-1, 1, -1, 1, 0, 1], Function: exponential(2) });
  expect([...m.triangles]).toEqual([-1, -1, 1, -1, -1, 1, 1, -1, -1, 1, 1, 1]);
  expect([...m.colors.slice(0, 9)]).toEqual([0, 0, 0, 64, 64, 64, 255, 255, 255]);
});

const boundary = [0, 0, 0, 4, 0, 8, 0, 12, 4, 12, 8, 12, 12, 12, 12, 8, 12, 4, 12, 0, 8, 0, 4, 0];
const internal = [4, 4, 4, 8, 8, 8, 8, 4];
const corners = [0, 0, 255, 255];

it.each([6, 7])('samples type %i patches in parameter space before applying the function', type => {
  const data = [0, ...boundary, ...(type === 7 ? internal : []), ...corners];
  const m = mesh(type, Uint8Array.from(data), { Function: exponential(2) });
  expect(m.triangles.length).toBe(12 * 12 * 2 * 6);
  expect(m.colors.length).toBe(12 * 12 * 2 * 9);
  const first = 2 * (6 * 12 + 6);
  expect([...m.triangles.slice(6 * first, 6 * first + 6)]).toEqual([6, 6, 7, 6, 6, 7]);
  expect([...m.colors.slice(9 * first, 9 * first + 3)]).toEqual([64, 64, 64]);
});

it('uses the tensor interior and curved Coons boundary', () => {
  const curved = boundary.slice();
  curved[2] = 4;
  const coons = mesh(6, Uint8Array.from([0, ...curved, ...corners]));
  expect(coons.triangles[6 * 12 * 12]).toBeCloseTo(1.5);
  const tensor = mesh(7, Uint8Array.from([0, ...boundary, 12, ...internal.slice(1), ...corners]));
  expect(tensor.triangles[6 * 2 * (12 * 6 + 6)]).toBeCloseTo(7.125);
});

it.each([1, 2, 3])('joins packed patches at edge %i without repeating control points', flag => {
  const bits = new Bits().write(0, 2);
  for (const n of [...boundary, ...corners]) bits.write(n, 8);
  bits.write(flag, 2);
  for (const n of [...boundary.slice(8), 0, 255]) bits.write(n, 8);
  const m = mesh(6, bits.bytes(), { BitsPerFlag: 2 });
  expect(m.triangles.length).toBe(2 * 288 * 6);
  expect([...m.triangles.slice(288 * 6, 288 * 6 + 2)]).toEqual(boundary.slice(6 * flag, 6 * flag + 2));
  expect(m.colors[288 * 9]).toBe(corners[flag]);
});

it('reduces tessellation without dropping late patches', () => {
  const data = new Uint8Array(700 * 29);
  for (let i = 0; i < 700; i++) data.set([0, ...boundary, ...corners], i * 29);
  const m = mesh(6, data);
  expect(m.triangles.length / 6).toBe(700 * 11 * 11 * 2);
});

it('rejects incomplete meshes, missing predecessors, invalid widths and unchecked row sizes', () => {
  expect(() => mesh(6, Uint8Array.of(0, 1))).toThrow(/^shading:/);
  expect(() => mesh(6, Uint8Array.from([1, ...boundary, ...corners]))).toThrow(/^shading:/);
  expect(() => mesh(4, Uint8Array.of(2, 0, 0, 0))).toThrow(/^shading:/);
  expect(() => mesh(4, new Uint8Array(), { BitsPerFlag: 0 })).toThrow(/^shading:/);
  expect(() => mesh(5, new Uint8Array(), { VerticesPerRow: 2 ** 40 })).toThrow(/^shading:/);
});
