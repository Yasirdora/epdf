import { Dict, Name, PdfString, Stream, type PdfValue } from './objects.js';
import { makeFunction, type ReadStream } from './functions.js';

export type { ReadStream } from './functions.js';
type RGB = [number, number, number];
type Samples = Uint8Array | Uint16Array;
type Convert = (values: readonly number[]) => RGB;

export interface ColorSpace {
  readonly name: string;
  readonly components: number;
  readonly initial: readonly number[];
  readonly base?: ColorSpace;
  /** Skip painting for /None. RGB and opaque image data alone cannot express this. */
  readonly nonMarking?: boolean;
  rgb(values: readonly number[]): RGB;
  decode(bits: number): number[];
  fill(samples: Samples, bits: number, decode: readonly number[] | undefined, out: Uint8ClampedArray): void;
}

function fail(reason: string): never {
  throw new Error('color: ' + reason);
}

function numbers(d: Dict, key: string, length: number, fallback?: number[]): number[] {
  const value = d.get(key);
  if (value === null && fallback) return fallback;
  if (!Array.isArray(value) || value.length !== length) fail('invalid ' + key);
  const array = d.numbers(key);
  if (!array?.every(Number.isFinite)) fail('invalid ' + key);
  return array;
}

function clamp(n: number, low = 0, high = 1): number {
  return Math.max(low, Math.min(high, n));
}

function byte(unit: number): number {
  return Math.round(255 * clamp(unit));
}

function gray(v: number): RGB {
  const c = byte(v);
  return [c, c, c];
}

function maximum(bits: number): number {
  if (!Number.isInteger(bits) || bits < 1 || bits > 16) fail('image bit depth not supported');
  return 2 ** bits - 1;
}

function unitRanges(count: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < count; i++) result.push(0, 1);
  return result;
}

function decoded(sample: number, max: number, ranges: readonly number[], i: number): number {
  const lo = ranges[2 * i]!;
  const hi = ranges[2 * i + 1]!;
  const t = sample / max;
  return (1 - t) * lo + t * hi;
}

function fillDevice(samples: Uint8Array, map: readonly number[], out: Uint8ClampedArray): void {
  const count = map.length / 2;
  const lookup = new Float64Array(256 * count);
  for (let j = 0; j < count; j++) {
    for (let n = 0; n < 256; n++) {
      const value = decoded(n, 255, map, j);
      lookup[256 * j + n] = count === 3 ? byte(value) : clamp(value);
    }
  }
  const inks = [0, 0, 0, 0];
  let previous = -1;
  let color: RGB = [0, 0, 0];
  for (let i = 0, p = 0; i < samples.length; i += count, p += 4) {
    if (count === 3) {
      out[p] = lookup[samples[i]!]!;
      out[p + 1] = lookup[256 + samples[i + 1]!]!;
      out[p + 2] = lookup[512 + samples[i + 2]!]!;
    } else {
      const key = ((samples[i]! << 24) | (samples[i + 1]! << 16) |
        (samples[i + 2]! << 8) | samples[i + 3]!) >>> 0;
      if (previous !== key) {
        for (let j = 0; j < 4; j++) inks[j] = lookup[256 * j + samples[i + j]!]!;
        color = press(inks);
        previous = key;
      }
      out[p] = color[0];
      out[p + 1] = color[1];
      out[p + 2] = color[2];
    }
    out[p + 3] = 255;
  }
}

function space(name: string, initial: number[], convert: Convert, ranges = unitRanges(initial.length),
  base?: ColorSpace, nonMarking = false): ColorSpace {
  const components = initial.length;
  for (let i = 0; i < components; i++) {
    if (ranges[2 * i]! > ranges[2 * i + 1]!) fail('reversed component range');
  }
  function decode(bits: number): number[] {
    const max = maximum(bits);
    return name === 'Indexed' ? [0, max] : ranges.slice();
  }
  function rgb(values: readonly number[]): RGB {
    if (values.length !== components) fail('wrong component count');
    for (let i = 0; i < components; i++) {
      if (!Number.isFinite(values[i])) fail('invalid component');
    }
    return convert(values);
  }
  function fill(samples: Samples, bits: number, mapping: readonly number[] | undefined,
    out: Uint8ClampedArray): void {
    const max = maximum(bits);
    if (!components) fail('pattern image not supported');
    const pixels = samples.length / components;
    if (!Number.isInteger(pixels) || pixels > 100000000 || out.length < 4 * pixels) fail('invalid image size');
    const map = mapping ?? decode(bits);
    if (map.length !== 2 * components) fail('invalid Decode');
    for (const n of map) if (!Number.isFinite(n)) fail('invalid Decode');
    if (bits === 8 && samples instanceof Uint8Array && pixels >= 256 &&
        (name === 'DeviceRGB' || name === 'DeviceCMYK')) {
      return fillDevice(samples, map, out);
    }
    const values = initial.slice();
    const cache: RGB[] | undefined = components === 1 ? [] : undefined;
    let previous = -1;
    let color: RGB = [0, 0, 0];
    for (let i = 0, p = 0; i < samples.length; i += components, p += 4) {
      if (cache) {
        const sample = samples[i]!;
        if (sample > max) fail('invalid sample');
        if (!cache[sample]) {
          values[0] = decoded(sample, max, map, 0);
          cache[sample] = rgb(values);
        }
        color = cache[sample]!;
      } else {
        let same = previous >= 0;
        for (let j = 0; j < components; j++) {
          const sample = samples[i + j]!;
          if (sample > max) fail('invalid sample');
          if (same && sample !== samples[previous + j]) same = false;
          values[j] = decoded(sample, max, map, j);
        }
        if (!same) color = rgb(values);
        previous = i;
      }
      out[p] = color[0];
      out[p + 1] = color[1];
      out[p + 2] = color[2];
      out[p + 3] = 255;
    }
  }
  return { name, components, initial, base, nonMarking, rgb, decode, fill };
}

// Interpolate the eight paper/ink overprints, then darken towards a neutral rich black.
// Each pair of adjacent entries varies cyan first, then magenta, then yellow.
const red = [255, 0, 236, 46, 255, 0, 237, 47];
const green = [255, 174, 0, 49, 242, 166, 28, 43];
const blue = [255, 239, 140, 146, 0, 81, 36, 42];

function press(inks: readonly number[]): RGB {
  const c = clamp(inks[0]!);
  const m = clamp(inks[1]!);
  const y = clamp(inks[2]!);
  const k = clamp(inks[3]!);
  const a = (1 - m) * (1 - y);
  const b = m * (1 - y);
  const d = (1 - m) * y;
  const e = m * y;
  const shadow = k * (1 - (c + m + y) / 3) / 255;
  function channel(table: number[], black: number): number {
    const clear = a * table[0]! + b * table[2]! + d * table[4]! + e * table[6]!;
    const cyan = a * table[1]! + b * table[3]! + d * table[5]! + e * table[7]!;
    const value = (1 - c) * clear + c * cyan;
    return Math.round(value * (1 - k + shadow * black));
  }
  return [channel(red, 35), channel(green, 31), channel(blue, 32)];
}

function device(name: string): ColorSpace {
  switch (name) {
    case 'DeviceGray': return space(name, [0], v => gray(v[0]!));
    case 'DeviceRGB': return space(name, [0, 0, 0], v => [byte(v[0]!), byte(v[1]!), byte(v[2]!)]);
    case 'DeviceCMYK': return space(name, [0, 0, 0, 1], press);
    default: fail('unknown device space');
  }
}

function multiply(matrix: number[], v: readonly number[]): RGB {
  function row(i: number): number {
    return matrix[i]! * v[0]! + matrix[i + 1]! * v[1]! + matrix[i + 2]! * v[2]!;
  }
  return [row(0), row(3), row(6)];
}

const bradford = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const inverse = [0.986993, -0.147054, 0.159963, 0.432305, 0.51836, 0.049291, -0.008529, 0.040043, 0.968487];
const toLinear = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556,
  0.0556434, -0.2040259, 1.0572252];
const d65 = multiply(bradford, [0.95047, 1, 1.08883]);

function srgb(c: number): number {
  return byte(c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
}

function adapt(white: number[], black: number[]): Convert {
  const source = multiply(bradford, white);
  if (white[1] !== 1 || white.some((w, i) => w <= black[i]! || black[i]! < 0) ||
      source.some(n => n <= 0 || !Number.isFinite(n))) fail('invalid reference points');
  const gain = source.map((n, i) => d65[i]! / n);
  return xyz => {
    const balanced = xyz.map((v, i) => (v - black[i]!) / (white[i]! - black[i]!) * white[i]!);
    const cone = multiply(bradford, balanced).map((v, i) => v * gain[i]!);
    const linear = multiply(toLinear, multiply(inverse, cone));
    if (!linear.every(Number.isFinite)) fail('invalid XYZ result');
    return [srgb(linear[0]), srgb(linear[1]), srgb(linear[2])];
  };
}

function labCurve(t: number): number {
  return t > 6 / 29 ? t ** 3 : (108 / 841) * (t - 4 / 29);
}

// ISO 32000-1, 8.6.5.2–4. PDF lists the columns of the CalRGB matrix in sequence.
function calibrated(name: string, d: Dict): ColorSpace {
  const white = numbers(d, 'WhitePoint', 3);
  const convert = adapt(white, numbers(d, 'BlackPoint', 3, [0, 0, 0]));
  if (name === 'CalGray') {
    const gamma = d.get('Gamma') ?? 1;
    if (typeof gamma !== 'number' || !Number.isFinite(gamma) || gamma <= 0) fail('invalid Gamma');
    return space(name, [0], v => convert(white.map(w => w * clamp(v[0]!) ** gamma)));
  }
  if (name === 'CalRGB') {
    const gamma = numbers(d, 'Gamma', 3, [1, 1, 1]);
    if (gamma.some(n => n <= 0)) fail('invalid Gamma');
    const m = numbers(d, 'Matrix', 9, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const matrix = [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!];
    return space(name, [0, 0, 0], v => convert(multiply(matrix, v.map((c, i) => clamp(c) ** gamma[i]!))));
  }
  const range = numbers(d, 'Range', 4, [-100, 100, -100, 100]);
  const a = (x: number) => clamp(x, range[0], range[1]);
  const b = (x: number) => clamp(x, range[2], range[3]);
  return space(name, [0, a(0), b(0)], v => {
    const t = (clamp(v[0]!, 0, 100) + 16) / 116;
    return convert([white[0]! * labCurve(t + a(v[1]!) / 500), labCurve(t),
      white[2]! * labCurve(t - b(v[2]!) / 200)]);
  }, [0, 100, ...range]);
}

type Resolve = (value: PdfValue) => ColorSpace;

function icc(profile: Stream, resolve: Resolve): ColorSpace {
  const d = profile.dict;
  const n = d.number('N');
  if (n !== 1 && n !== 3 && n !== 4) fail('ICC component count not supported');
  const alternate = d.get('Alternate');
  const target = alternate === null ? device(n === 1 ? 'DeviceGray' : n === 3 ? 'DeviceRGB' : 'DeviceCMYK')
    : resolve(Array.isArray(alternate) ? checkedArray(d, 'Alternate') : alternate);
  if (target.components !== n) fail('invalid ICC alternate');
  const ranges = numbers(d, 'Range', 2 * n, target.name === 'Lab' ? target.decode(8) : unitRanges(n));
  const restrict = (v: number, i: number) => clamp(v, ranges[2 * i], ranges[2 * i + 1]);
  return space('ICCBased', new Array<number>(n).fill(0).map(restrict), v => target.rgb(v.map(restrict)), ranges);
}

function indexed(args: PdfValue[], resolve: Resolve, read: ReadStream): ColorSpace {
  const base = resolve(args[1] ?? null);
  if (base.name === 'Indexed' || base.name === 'Pattern') fail('invalid indexed base');
  if (typeof args[2] !== 'number' || args[2] < 0) fail('invalid hival');
  const high = Math.min(255, Math.trunc(args[2]));
  const lookup = args[3];
  const found = lookup instanceof Stream ? read(lookup) : lookup instanceof PdfString ? lookup.bytes : undefined;
  if (!found) fail('missing palette');
  // A palette that ends too early: the colours it doesn't have are black.
  const data = new Uint8Array((high + 1) * base.components);
  data.set(found.subarray(0, data.length));
  const ranges = base.decode(8);
  const palette: RGB[] = [];
  for (let i = 0; i <= high; i++) {
    const values = base.initial.map((_, j) => decoded(data[i * base.components + j]!, 255, ranges, j));
    palette.push(base.rgb(values));
  }
  return space('Indexed', [0], v => {
    const c = palette[Math.round(clamp(v[0]!, 0, high))]!;
    return [c[0], c[1], c[2]];
  }, [0, high], base, base.nonMarking);
}

function spot(name: string, args: PdfValue[], resolve: Resolve, read: ReadStream): ColorSpace {
  const names = name === 'Separation' ? [args[1]] : args[1];
  if (!Array.isArray(names) || !names.length || names.length > 256) fail('invalid colorants');
  let none = true;
  for (const n of names) {
    if (!(n instanceof Name)) fail('invalid colorant name');
    if (n.name === 'All') {
      if (name !== 'Separation') fail('invalid All colorant');
      return space(name, [1], v => gray(1 - clamp(v[0]!)));
    }
    if (n.name !== 'None') none = false;
  }
  const initial = new Array<number>(names.length).fill(1);
  if (none) return space(name, initial, () => [255, 255, 255], undefined, undefined, true);
  const alternate = resolve(args[2] ?? null);
  const tint = makeFunction(args[3] ?? null, read);
  // ISO 32000-1, 8.6.6.5: even None inputs reach the alternate tint transform.
  return space(name, initial, v => alternate.rgb(tint(v.map(x => clamp(x)))));
}

function checkedArray(d: Dict, key: string): PdfValue[] {
  const raw = d.get(key);
  if (!Array.isArray(raw) || raw.length > 5) fail('invalid colour space array');
  // Lists inside the list have references of their own: a spot colour's alternate, for one.
  return d.value(key) as PdfValue[];
}

/**
 * Stands in for a colour space that can't be read, so that text set in it stays visible.
 * What is known is the direction: more of a spot colour is more ink, more of anything else follows the number of its components.
 */
export function guessedColorSpace(value: PdfValue): ColorSpace {
  const family = Array.isArray(value) ? value[0] : value;
  const ink = family instanceof Name && (family.name === 'Separation' || family.name === 'DeviceN');
  const rgb = (values: readonly number[]): RGB => {
    if (!values.length) return [0, 0, 0];
    if (ink) return gray(1 - clamp(Math.max(...values)));
    const known = values.length === 1 ? 'DeviceGray' : values.length === 3 ? 'DeviceRGB' : values.length === 4 ? 'DeviceCMYK' : undefined;
    return known ? device(known).rgb(values.map((v) => clamp(v))) : [0, 0, 0];
  };
  return { ...space('Unknown', [], rgb), rgb };
}

export function makeColorSpace(value: PdfValue, resources: Dict | undefined, read: ReadStream): ColorSpace {
  const definitions = resources?.dict('ColorSpace') ?? resources;
  // A DefaultRGB ICC profile may itself specify DeviceRGB as its fallback (8.6.5.6).
  const withDefaults = new Set<PdfValue>();
  const withoutDefaults = new Set<PdfValue>();
  function resolve(item: PdfValue, defaults: boolean): ColorSpace {
    const active = defaults ? withDefaults : withoutDefaults;
    if (withDefaults.size + withoutDefaults.size >= 32 || active.has(item)) fail('recursive colour space');
    active.add(item);
    try {
      const args = Array.isArray(item) ? item : [item];
      const family = args[0];
      if (!(family instanceof Name) || args.length > 5) fail('invalid colour space');
      let name = family.name;
      if (name === 'G') name = 'DeviceGray';
      if (name === 'RGB') name = 'DeviceRGB';
      if (name === 'CMYK') name = 'DeviceCMYK';
      if (name === 'I') name = 'Indexed';
      const next = (v: PdfValue) => resolve(v, defaults);
      function named(key: string): PdfValue {
        const found = definitions?.value(key) ?? null;
        return Array.isArray(found) ? checkedArray(definitions!, key) : found;
      }
      switch (name) {
        case 'DeviceGray':
        case 'DeviceRGB':
        case 'DeviceCMYK': {
          const direct = device(name);
          const replacement = defaults ? named('Default' + name.slice(6)) : null;
          if (replacement === null) return direct;
          const result = next(replacement);
          if (result.components !== direct.components) fail('default component mismatch');
          return result;
        }
        case 'CalGray':
        case 'CalRGB':
        case 'Lab':
          if (!(args[1] instanceof Dict)) fail('missing calibration dictionary');
          return calibrated(name, args[1]);
        case 'ICCBased':
          if (!(args[1] instanceof Stream)) fail('missing ICC profile');
          return icc(args[1], v => resolve(v, false));
        case 'Indexed': return indexed(args, next, read);
        case 'Separation':
        case 'DeviceN': return spot(name, args, next, read);
        case 'Pattern': {
          const base = args.length > 1 ? next(args[1]!) : undefined;
          if (base?.name === 'Pattern') fail('invalid pattern base');
          return space(name, base?.initial.slice() ?? [], v => base ? base.rgb(v) : fail('pattern RGB not supported'),
            base?.decode(8), base, base?.nonMarking);
        }
        default: {
          const found = named(name);
          if (found === null) fail('missing or not supported colour space: ' + name);
          return next(found);
        }
      }
    } finally {
      active.delete(item);
    }
  }
  return resolve(value, true);
}
