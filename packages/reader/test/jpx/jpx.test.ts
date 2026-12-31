import { describe, expect, it } from 'vitest';
import { decodeJpx } from '../../src/images/jpx.js';
import * as samples from './jpx-samples.js';

function bytes(base64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}

function pattern(width: number, height: number, components: number): Uint8Array {
  const data = new Uint8Array(width * height * components);
  let i = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < components; k++) data[i++] = x * 13 + y * 17 + k * 61 + (x * y) % 53;
    }
  }
  return data;
}

describe('Pillow reference pictures', () => {
  it.each(['LRCP', 'RLCP', 'RPCL', 'PCRL', 'CPRL'] as const)('reads %s with three layers and small precincts', name => {
    const picture = decodeJpx(bytes(samples[name]));
    expect(picture.colour).toBeUndefined();
    expect(picture.data).toEqual(pattern(19, 17, 3));
  });

  it.each(['bypass', 'terminated', 'causal', 'mixed', 'allStyles', 'maxshift'] as const)(
    'reads %s with three quality layers', name => {
      expect(decodeJpx(bytes(samples[name])).data).toEqual(pattern(13, 11, 1));
    },
  );

  it('preserves an odd sized grey picture', () => {
    expect(decodeJpx(bytes(samples.grey))).toEqual({
      width: 7, height: 9, components: 1, bitsPerComponent: 8, data: pattern(7, 9, 1), colour: 'grey',
    });
  });

  it('inverts the reversible colour transform', () => {
    expect(decodeJpx(bytes(samples.colour))).toEqual({
      width: 13, height: 11, components: 3, bitsPerComponent: 8, data: pattern(13, 11, 3), colour: 'rgb',
    });
  });

  it('preserves 16-bit precision until scaling to bytes', () => {
    const picture = decodeJpx(bytes(samples.grey16));
    expect(picture.bitsPerComponent).toBe(16);
    const expected = new Uint8Array(17 * 11);
    for (let i = 0; i < expected.length; i++) {
      const value = ((i % 17) * 3931 + Math.floor(i / 17) * 2459) % 65536;
      expected[i] = Math.round(value / 257);
    }
    expect(picture.data).toEqual(expected);
  });

  it('uses absolute parity for odd tile and image origins', () => {
    expect(decodeJpx(bytes(samples.tiles)).data).toEqual(pattern(29, 25, 1));
  });

  it.each(['lossy', 'lossyGrey'] as const)('matches %s reference pixels within one grey level on average', name => {
    const expected = bytes(samples[`${name}Pixels`]);
    const data = decodeJpx(bytes(samples[name])).data;
    expect(data.length).toBe(expected.length);
    const total = data.reduce((sum, v, i) => sum + Math.abs(v - expected[i]!), 0);
    expect(total / data.length).toBeLessThan(1);
  });
});

const word = (n: number) => [n >>> 8 & 255, n & 255];
const long = (n: number) => [...word(n >>> 16), ...word(n)];
const marker = (code: number, ...payload: number[]) => [255, code, ...word(payload.length + 2), ...payload];

function box(name: string, ...payload: number[]): number[] {
  return [...long(payload.length + 8), ...Array.from(name, s => s.charCodeAt(0)), ...payload];
}

interface Options {
  width?: number;
  height?: number;
  depths?: number[];
  dx?: number[];
  layers?: number;
  flags?: number;
  style?: number;
  transform?: number;
  quant?: number[];
  extra?: number[];
}

function mainHeader(options: Options): number[] {
  const { width = 1, height = 1, depths = [7], dx = [], layers = 1, flags = 0, style = 0,
    transform = 1, quant = [32, 64], extra = [] } = options;
  return [
    255, 79,
    ...marker(81, 0, 0, ...long(width), ...long(height), ...long(0), ...long(0),
      ...long(width), ...long(height), ...long(0), ...long(0), ...word(depths.length),
      ...depths.flatMap((b, i) => [b, dx[i] ?? 1, 1])),
    ...marker(82, flags, 0, ...word(layers), 0, 0, 4, 4, style, transform),
    ...marker(92, ...quant),
    ...extra,
  ];
}

function tilePart(body: number[], part = 0, extra: number[] = []): number[] {
  const length = 14 + extra.length + body.length;
  return [...marker(144, 0, 0, ...long(length), part, 0), ...extra, 255, 147, ...body];
}

function stream(body: number[], options: Options = {}): number[] {
  return [...mainHeader(options), ...tilePart(body), 255, 217];
}

// A single cleanup pass with one significant coefficient. The two MQ intervals
// select significance and then the desired sign in the initial contexts.
function packet(sign: number, zero = 7, layer = 0): number[] {
  if (sign === 0) return [0];
  const bits = '1' + '0'.repeat(layer) + '1' + '0'.repeat(zero) + '100001';
  const header = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const result: number[] = [];
  for (let i = 0; i < header.length; i += 8) result.push(parseInt(header.slice(i, i + 8), 2));
  result.push(sign < 0 ? 6 : 0);
  return result;
}

function jp2(codestream: number[], depths: number[], ...metadata: number[][]): Uint8Array {
  return Uint8Array.from([
    ...box('jP  ', 13, 10, 135, 10),
    ...box('ftyp', 106, 112, 50, 32, 0, 0, 0, 0, 106, 112, 50, 32),
    ...box('jp2h',
      ...box('ihdr', ...long(1), ...long(1), ...word(depths.length), 255, 7, 0, 0),
      ...box('bpcc', ...depths), ...metadata.flat()),
    ...box('jp2c', ...codestream),
  ]);
}

const colour = (n: number) => box('colr', 1, 0, 0, ...long(n));
const decode = (source: number[]) => decodeJpx(Uint8Array.from(source));

describe('packet and marker syntax', () => {
  it.each([1, 2, 4, 8, 12, 16])('scales %i-bit signed samples', bits => {
    const input = stream(packet(-1, bits - 1), { depths: [127 + bits], quant: [32, bits * 8] });
    const pic = decode(input);
    expect(pic.bitsPerComponent).toBe(bits);
    expect(pic.data[0]).toBe(Math.round(255 * (2 ** (bits - 1) - 1) / (2 ** bits - 1)));
  });

  it('reads derived quantization and reconstructs at the bin midpoint', () => {
    const input = stream(packet(1, 6), { transform: 0, quant: [33, 56, 0] });
    expect(decode(input).data[0]).toBe(131);
  });

  it('uses component-specific coding and quantization', () => {
    const extra = [...marker(83, 1, 0, 0, 4, 4, 0, 0), ...marker(93, 1, 34, 56, 0)];
    const input = stream([...packet(1), ...packet(1, 6)], { depths: [7, 7], extra });
    expect(Array.from(decode(input).data)).toEqual([129, 131]);
  });

  it('joins packed headers split between PPT markers, with SOP in the body', () => {
    const [a, b, body] = packet(-1);
    const extra = [...marker(97, 1, b!, 255, 146), ...marker(97, 0, a!)];
    const part = tilePart([...marker(145, 0, 0), body!], 0, extra);
    expect(decode([...mainHeader({ flags: 6 }), ...part, 255, 217]).data[0]).toBe(127);
  });

  it('reads PPM across marker boundaries and continues into a second tile part', () => {
    const [a, b, body] = packet(1, 7, 1);
    const extra = [...marker(96, 0, ...long(1), 0, ...long(2), a!), ...marker(96, 1, b!)];
    const source = [...mainHeader({ layers: 2, extra }), ...tilePart([]), ...tilePart([body!], 1), 255, 217];
    expect(decode(source).data[0]).toBe(129);
  });

  it('skips already emitted packets when progression changes', () => {
    const extra = marker(95, 0, 1, 0, 1, 1, 2, 4, 0, 0, 0, 1, 1, 2, 0);
    const input = stream([...packet(-1), ...packet(1)], { depths: [7, 7], extra });
    expect(Array.from(decode(input).data)).toEqual([129, 127]);
  });

  it('upsamples each component before interleaving', () => {
    const input = stream([0, ...packet(1)], { width: 3, depths: [7, 7], dx: [1, 3] });
    expect(Array.from(decode(input).data)).toEqual([128, 129, 128, 129, 128, 129]);
  });

  it('removes maxshift only above the ROI threshold', () => {
    const extra = [...marker(94, 0, 0, 8), ...marker(94, 1, 0, 8)];
    const input = stream([...packet(1), ...packet(-1, 15)], { depths: [7, 7], extra });
    expect(Array.from(decode(input).data)).toEqual([129, 127]);
  });
});

describe('JP2 channels', () => {
  it('maps a palette, mixed component depths, channel order and alpha', () => {
    const depths = [0, 7];
    const source = stream([...packet(0), ...packet(1)], { depths });
    const palette = box('pclr', 0, 2, 3, 3, 7, 135, 0, 0, 0, 15, 23, 255);
    const mapping = box('cmap', 0, 0, 1, 2, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0);
    const defs = box('cdef', 0, 4, 0, 0, 0, 0, 0, 3, 0, 1, 0, 0, 0, 2,
      0, 2, 0, 0, 0, 1, 0, 3, 0, 1, 0, 0);
    const pic = decodeJpx(jp2(source, depths, colour(16), palette, mapping, defs));
    expect(pic.alpha).toBe(3);
    expect(pic.bitsPerComponent).toBe(4);
    expect(pic.colour).toBe('rgb');
    expect(Array.from(pic.data)).toEqual([255, 23, 127, 129]);
  });

  it('converts sYCC to RGB exactly once', () => {
    const depths = [7, 7, 7];
    const source = stream([0, ...packet(1), ...packet(-1)], { depths });
    const pic = decodeJpx(jp2(source, depths, colour(18)));
    expect(pic.colour).toBe('rgb');
    expect(Array.from(pic.data)).toEqual([127, 128, 130]);
  });

  it('reports an embedded colour profile', () => {
    expect(decodeJpx(jp2(stream([0]), [7], box('colr', 2, 0, 0, 1))).colour).toBe('icc');
  });

  it('reports CMYK', () => {
    const depths = [7, 7, 7, 7];
    expect(decodeJpx(jp2(stream([0, 0, 0, 0], { depths }), depths, colour(12))).colour).toBe('cmyk');
  });
});

describe('damaged and unsupported input', () => {
  it('keeps completed packets when a later header ends early', () => {
    const input = stream([...packet(1), ...packet(-1)], { depths: [7, 7] });
    expect(Array.from(decode(input.slice(0, -4)).data)).toEqual([129, 128]);
    const told = (data: number[]): boolean => {
      let lost = false;
      decodeJpx(Uint8Array.from(data), () => (lost = true));
      return lost;
    };
    expect([told(input), told(input.slice(0, -4))]).toEqual([false, true]);
  });

  it('accepts truncated JP2 boxes after image data', () => {
    const input = bytes(samples.grey);
    expect(decodeJpx(input.subarray(0, input.length - 2)).data).toEqual(pattern(7, 9, 1));
  });

  it.each([[16385, 1], [1, 0], [16000, 16000], [0xffffffff, 100]])('rejects dimensions %i × %i', (width, height) => {
    expect(() => decode(stream([0], { width, height }))).toThrow(/^Jpx:/);
  });

  it.each([[], [255, 79], [255, 79, 255, 81, 0, 1], [0, 0, 0, 5, 1, 2, 3, 4]])(
    'bounds damaged marker and box reads', (...input) => {
      expect(() => decode(input)).toThrow(/^Jpx:/);
    },
  );

  it('checks segmentation symbols', () => {
    expect(() => decode(stream(packet(1), { style: 32 }))).toThrow(/^Jpx: invalid segmentation symbol/);
  });

  it.each([{ style: 64 }, { transform: 2 }, { depths: [16] }, { quant: [35] }])(
    'rejects unsupported coding features', options => {
      expect(() => decode(stream([0], options))).toThrow(/^Jpx: .*not supported/);
    },
  );

  it('rejects unknown colour spaces', () => {
    expect(() => decodeJpx(jp2(stream([0]), [7], colour(99)))).toThrow(/^Jpx: .*not supported/);
  });
});
