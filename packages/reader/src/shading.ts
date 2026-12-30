import { Dict, Stream, type PdfValue } from './objects.js';
import { makeColorSpace, type ColorSpace } from './color.js';
import { makeFunction, type PdfFunction, type ReadStream } from './functions.js';

type RGB = [number, number, number];
type Point = [number, number];
type Circle = [number, number, number];
type Stop = [number, string];
type Extend = [boolean, boolean];
type Mesh = { kind: 'mesh'; triangles: Float32Array; colors: Uint8ClampedArray };

export type ShadingPaint =
  | { kind: 'axial'; from: Point; to: Point; extend: Extend; stops: Stop[] }
  | { kind: 'radial'; from: Circle; to: Circle; extend: Extend; stops: Stop[] }
  | { kind: 'function'; domain: [number, number, number, number]; matrix: number[]; at(x: number, y: number): RGB }
  | Mesh;

export interface Shading {
  paint: ShadingPaint;
  background?: RGB;
  bbox?: number[];
  nonMarking?: boolean;
}

function fail(reason: string): never {
  throw new Error('shading: ' + reason);
}

function entry(d: Dict, key: string, limit: number): PdfValue {
  const value = d.get(key);
  if (!Array.isArray(value)) return value;
  if (value.length > limit) fail('oversized ' + key);
  return d.array(key)!;
}

function numbers(d: Dict, key: string, length: number, fallback?: number[]): number[] {
  const value = entry(d, key, length);
  if (value === null && fallback) return fallback;
  if (!Array.isArray(value) || value.length !== length) fail('invalid ' + key);
  for (const n of value) if (!Number.isFinite(n)) fail('invalid ' + key);
  return value as number[];
}

function hex(rgb: RGB): string {
  return '#' + rgb.map(n => n.toString(16).padStart(2, '0')).join('');
}

type Shade = (values: number[]) => RGB;

// Uniform probes alone can miss a narrow stitch or a single nonzero sample (7.10.2, 7.10.4).
function breakpoints(start: number, end: number, source: PdfValue): number[] {
  const positions = new Set<number>();
  for (let i = 0; i <= 32; i++) positions.add(i / 32);
  function add(x: number): void {
    const t = (x - start) / (end - start);
    if (t > 0 && t < 1) positions.add(t);
    if (positions.size > 8192) fail('too many gradient intervals');
  }
  for (const part of Array.isArray(source) ? source : [source]) {
    const dict = part instanceof Stream ? part.dict : part;
    if (!(dict instanceof Dict)) continue;
    const [lo, hi] = numbers(dict, 'Domain', 2) as Point;
    add(lo);
    add(hi);
    if (dict.number('FunctionType') === 3) {
      const bounds = entry(dict, 'Bounds', 1024);
      if (Array.isArray(bounds)) for (const x of bounds) if (typeof x === 'number') add(x);
    } else if (dict.number('FunctionType') === 0) {
      const last = numbers(dict, 'Size', 1)[0]! - 1;
      const [a, b] = numbers(dict, 'Encode', 2, [0, last]) as Point;
      if (a === b) continue;
      const first = Math.max(0, Math.ceil(Math.min(a, b)));
      const limit = Math.min(last, Math.max(a, b));
      if (limit - first > 8192) fail('too many gradient samples');
      for (let i = first; i <= limit; i++) add(lo + (hi - lo) * ((i - a) / (b - a)));
    }
  }
  return Array.from(positions).sort((x, y) => x - y);
}

function gradientStops(domain: number[], shade: Shade, source: PdfValue): Stop[] {
  const start = domain[0]!;
  const end = domain[1]!;
  const color = (t: number) => shade([(1 - t) * start + t * end]);
  const stops: Stop[] = [];
  function split(a: number, left: RGB, b: number, right: RGB, depth: number): void {
    if (stops.length >= 16384) fail('gradient too complex');
    if (depth < 18 && b - a > 1e-8) {
      const mid = (a + b) / 2;
      const center = color(mid);
      const bends = (v: RGB, f: number) => v.some((n, i) =>
        Math.abs(n - (left[i]! * (1 - f) + right[i]! * f)) > 1);
      if (bends(center, 0.5) || bends(color((a + mid) / 2), 0.25) || bends(color((mid + b) / 2), 0.75)) {
        split(a, left, mid, center, depth + 1);
        split(mid, center, b, right, depth + 1);
        return;
      }
    }
    stops.push([b, hex(right)]);
  }
  let a = 0;
  let left = color(0);
  stops.push([0, hex(left)]);
  for (const b of breakpoints(start, end, source)) {
    if (b === 0) continue;
    const right = color(b);
    split(a, left, b, right, 0);
    left = right;
    a = b;
  }
  return stops;
}

function gradient(d: Dict, radial: boolean, shade: Shade, source: PdfValue): ShadingPaint {
  const coords = numbers(d, 'Coords', radial ? 6 : 4);
  const domain = numbers(d, 'Domain', 2, [0, 1]);
  const ext = entry(d, 'Extend', 2) ?? [false, false];
  if (!Array.isArray(ext) || ext.length !== 2 || typeof ext[0] !== 'boolean' ||
      typeof ext[1] !== 'boolean') fail('invalid Extend');
  const extend: Extend = [ext[0], ext[1]];
  const stops = gradientStops(domain, shade, source);
  if (radial) {
    if (coords[2]! < 0 || coords[5]! < 0) fail('negative radius');
    return { kind: 'radial', from: coords.slice(0, 3) as Circle, to: coords.slice(3) as Circle, extend, stops };
  }
  return { kind: 'axial', from: coords.slice(0, 2) as Point, to: coords.slice(2) as Point, extend, stops };
}

const triangleLimit = 200000;
type Vertex = { point: Point; color: RGB };

class Triangles {
  private positions: number[] = [];
  private colors: number[] = [];

  add(a: Vertex, b: Vertex, c: Vertex): void {
    if (this.positions.length >= 6 * triangleLimit) fail('triangle limit exceeded');
    for (const v of [a, b, c]) {
      this.positions.push(v.point[0], v.point[1]);
      this.colors.push(v.color[0], v.color[1], v.color[2]);
    }
  }

  join(previous: Vertex[], current: Vertex[]): void {
    for (let i = 1; i < current.length; i++) {
      this.add(previous[i - 1]!, previous[i]!, current[i - 1]!);
      this.add(previous[i]!, current[i - 1]!, current[i]!);
    }
  }

  finish(): Mesh {
    if (!this.positions.length) fail('incomplete mesh');
    const triangles = new Float32Array(this.positions);
    if (!triangles.every(Number.isFinite)) fail('coordinate overflow');
    return { kind: 'mesh', triangles, colors: new Uint8ClampedArray(this.colors) };
  }
}

function width(d: Dict, key: string, allowed: number[]): number {
  const n = d.number(key);
  if (n === undefined || !allowed.includes(n)) fail('invalid ' + key);
  return n;
}

class MeshReader {
  position = 0;
  readonly flags: number;
  readonly pointBits: number;
  readonly colorBits: number;
  private readonly coordinate: number;
  private readonly component: number;
  private readonly decode: number[];

  constructor(private data: Uint8Array, d: Dict, type: number, private count: number) {
    this.flags = type === 5 ? 0 : width(d, 'BitsPerFlag', [2, 4, 8]);
    this.coordinate = width(d, 'BitsPerCoordinate', [1, 2, 4, 8, 12, 16, 24, 32]);
    this.component = width(d, 'BitsPerComponent', [1, 2, 4, 8, 12, 16]);
    this.pointBits = 2 * this.coordinate;
    this.colorBits = count * this.component;
    this.decode = numbers(d, 'Decode', 4 + 2 * count);
  }

  get remaining(): number {
    return this.data.length * 8 - this.position;
  }

  align(): void {
    this.position = Math.ceil(this.position / 8) * 8;
  }

  private bits(n: number): number {
    if (n > this.remaining) fail('truncated field');
    let value = 0;
    while (n > 0) {
      const available = 8 - this.position % 8;
      const take = Math.min(n, available);
      const byte = this.data[Math.floor(this.position / 8)]!;
      value = value * (1 << take) + ((byte >>> (available - take)) & ((1 << take) - 1));
      this.position += take;
      n -= take;
    }
    return value;
  }

  flag(): number {
    return this.bits(this.flags) & 3;
  }

  private field(bits: number, index: number): number {
    const t = this.bits(bits) / (2 ** bits - 1);
    return (1 - t) * this.decode[index]! + t * this.decode[index + 1]!;
  }

  point(): Point {
    return [this.field(this.coordinate, 0), this.field(this.coordinate, 2)];
  }

  color(): number[] {
    const values: number[] = [];
    for (let i = 0; i < this.count; i++) values.push(this.field(this.component, 4 + 2 * i));
    return values;
  }
}

function gouraud(reader: MeshReader, rowSize: number, shade: Shade, mesh: Triangles): void {
  const vertexBits = reader.flags + reader.pointBits + reader.colorBits;
  let previous: Vertex[] = [];
  let current: Vertex[] = [];
  while (reader.remaining >= vertexBits) {
    const flag = reader.flag();
    const vertex = { point: reader.point(), color: shade(reader.color()) };
    reader.align();
    if (!rowSize && !current.length && flag !== 0) {
      if (flag === 3 || !previous.length) fail('invalid triangle continuation');
      current.push(previous[flag === 1 ? 1 : 0]!, previous[2]!);
    }
    current.push(vertex);
    if (current.length === (rowSize || 3)) {
      if (!rowSize) mesh.add(current[0]!, current[1]!, current[2]!);
      else if (previous.length) mesh.join(previous, current);
      previous = current;
      current = [];
    }
  }
}

type Patch = { points: Point[]; colors: number[][] };

function patch(reader: MeshReader, count: number, previous?: Patch): Patch {
  const flag = reader.flag();
  const points: Point[] = [];
  const colors: number[][] = [];
  if (flag) {
    if (!previous) fail('missing shared edge');
    for (let i = 0; i < 4; i++) points.push(previous.points[(3 * flag + i) % 12]!);
    colors.push(previous.colors[flag]!, previous.colors[(flag + 1) % 4]!);
  }
  while (points.length < count) points.push(reader.point());
  while (colors.length < 4) colors.push(reader.color());
  return { points, colors };
}

function bernstein(t: number): number[] {
  const s = 1 - t;
  return [s ** 3, 3 * s * s * t, 3 * s * t * t, t ** 3];
}

function blend(corners: number[][], i: number, u: number, v: number): number {
  return (1 - v) * ((1 - u) * corners[0]![i]! + u * corners[3]![i]!) +
    v * ((1 - u) * corners[1]![i]! + u * corners[2]![i]!);
}

// ISO 32000-1, 8.7.4.5.7–8. Rows run from the bottom of Figure 32 upwards.
const rows = [[0, 11, 10, 9], [1, 12, 15, 8], [2, 13, 14, 7], [3, 4, 5, 6]];

function surface(points: Point[], u: number, v: number): Point {
  const horizontal = bernstein(u);
  const vertical = bernstein(v);
  const result: Point = [0, 0];
  for (let axis = 0; axis < 2; axis++) {
    let value = 0;
    if (points.length === 16) {
      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
          value += horizontal[i]! * vertical[j]! * points[rows[j]![i]!]![axis]!;
        }
      }
    } else {
      // The two ruled surfaces count the bilinear corner surface twice.
      for (let i = 0; i < 4; i++) {
        const bottom = points[rows[0]![i]!]![axis]!;
        const top = points[rows[3]![i]!]![axis]!;
        value += horizontal[i]! * ((1 - v) * bottom + v * top);
        value += vertical[i]! * ((1 - u) * points[i]![axis]! + u * points[9 - i]![axis]!);
      }
      value -= blend([points[0]!, points[3]!, points[6]!, points[9]!], axis, u, v);
    }
    result[axis] = value;
  }
  return result;
}

function tessellate(p: Patch, steps: number, shade: Shade, mesh: Triangles): void {
  let previous: Vertex[] = [];
  for (let j = 0; j <= steps; j++) {
    const current: Vertex[] = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const v = j / steps;
      const values = p.colors[0]!.map((_, k) => blend(p.colors, k, u, v));
      current.push({ point: surface(p.points, u, v), color: shade(values) });
    }
    if (j) mesh.join(previous, current);
    previous = current;
  }
}

function patches(reader: MeshReader, count: number, shade: Shade, mesh: Triangles): void {
  // Count records first so a large mesh keeps all its patches and shared edges match.
  let total = 0;
  while (reader.remaining >= reader.flags) {
    const flag = reader.flag();
    const length = reader.pointBits * (count - (flag ? 4 : 0)) + reader.colorBits * (flag ? 2 : 4);
    if (reader.remaining < length) break;
    reader.position += length;
    if (++total > triangleLimit / 2) fail('patch limit exceeded');
  }
  reader.position = 0;
  const steps = Math.min(12, Math.floor(Math.sqrt(triangleLimit / (2 * total))));
  let previous: Patch | undefined;
  for (let i = 0; i < total; i++) {
    previous = patch(reader, count, previous);
    tessellate(previous, steps, shade, mesh);
  }
}

function meshPaint(stream: Stream, type: number, read: ReadStream, components: number, shade: Shade): Mesh {
  const reader = new MeshReader(read(stream), stream.dict, type, components);
  const mesh = new Triangles();
  if (type === 5) {
    const size = stream.dict.number('VerticesPerRow') ?? 0;
    if (!Number.isInteger(size) || size < 2 || size > triangleLimit / 2 + 1) fail('invalid row size');
    gouraud(reader, size, shade, mesh);
  } else if (type === 4) gouraud(reader, 0, shade, mesh);
  else patches(reader, type === 6 ? 12 : 16, shade, mesh);
  return mesh.finish();
}

function paint(value: Dict | Stream, d: Dict, space: ColorSpace, read: ReadStream): ShadingPaint {
  const type = d.number('ShadingType') ?? 0;
  if (!Number.isInteger(type) || type < 1 || type > 7) fail('shading type not supported');
  const source = entry(d, 'Function', 256);
  const fn: PdfFunction | undefined = source === null ? undefined : makeFunction(source, read);
  if (type <= 3 && !fn) fail('missing Function');
  const shade: Shade = values => space.rgb(fn ? fn(values) : values);
  if (type === 1) {
    const domain = numbers(d, 'Domain', 4, [0, 1, 0, 1]) as [number, number, number, number];
    const matrix = numbers(d, 'Matrix', 6, [1, 0, 0, 1, 0, 0]);
    return { kind: 'function', domain, matrix, at: (x, y) => shade([x, y]) };
  }
  if (type < 4) return gradient(d, type === 3, shade, source);
  if (!(value instanceof Stream)) fail('missing mesh stream');
  return meshPaint(value, type, read, fn ? 1 : space.components, shade);
}

export function makeShading(value: Dict | Stream, resources: Dict | undefined, read: ReadStream): Shading {
  const d = value instanceof Stream ? value.dict : value;
  const space = makeColorSpace(entry(d, 'ColorSpace', 5), resources, read);
  if (space.name === 'Pattern') fail('pattern shading not supported');
  const result: Shading = { paint: paint(value, d, space, read) };
  if (space.nonMarking) result.nonMarking = true;
  if (d.get('Background') !== null) result.background = space.rgb(numbers(d, 'Background', space.components));
  if (d.get('BBox') !== null) result.bbox = numbers(d, 'BBox', 4);
  return result;
}
