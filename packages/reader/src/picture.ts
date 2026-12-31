/** Pictures (ISO 32000-2, 8.9): from any filter, depth and colour space to RGBA. */
import { makeColorSpace } from './color.js';
import type { PdfFile } from './file.js';
import { decodeCcitt } from './images/ccitt.js';
import { decodeJbig2 } from './images/jbig2.js';
import { decodeJpeg } from './images/jpeg.js';
import { decodeJpx } from './images/jpx.js';
import { Dict, Name, Stream, type PdfValue } from './objects.js';

export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const MOST_PIXELS = 100_000_000;

/** The samples of a picture before its colours are looked up. */
interface Samples {
  width: number;
  height: number;
  components: number;
  bits: number;
  data: Uint8Array | Uint16Array;
  /** the colour space the picture brings itself (JPEG 2000) */
  space?: PdfValue;
  alpha?: Uint8Array;
}

export class PictureReader {
  constructor(private readonly file: PdfFile, private readonly report: (problem: string) => void = () => {}) {}

  /** A stencil: opaque where the current colour is to be painted. */
  stencil(stream: Stream): Pixels {
    const samples = this.samples(stream, 1, 1);
    const inverted = stream.dict.array('Decode')?.[0] === 1;
    const paint = inverted ? 1 : 0;
    const data = new Uint8ClampedArray(samples.width * samples.height * 4);
    for (let i = 0; i < samples.width * samples.height; i++) if (samples.data[i] === paint) data[i * 4 + 3] = 255;
    return { width: samples.width, height: samples.height, data };
  }

  picture(stream: Stream, resources: Dict | undefined): Pixels {
    const { dict } = stream;
    const { samples, pixels } = this.colors(stream, resources);
    const soft = dict.stream('SMask');
    const mask = dict.get('Mask');
    if (soft) return withAlpha(pixels, this.softMask(soft, resources), soft.dict.numbers('Matte'));
    // An explicit mask hides where its samples are 1; a stencil paints where they are 0. That is the same.
    if (mask instanceof Stream && mask.dict.bool('ImageMask')) return withAlpha(pixels, this.stencil(mask));
    if (Array.isArray(mask)) colorKey(samples, mask, pixels.data);
    else if (samples.alpha && (dict.number('SMaskInData') ?? 0) > 0) {
      for (let i = 0; i < samples.alpha.length; i++) pixels.data[i * 4 + 3] = samples.alpha[i]!;
      if (dict.number('SMaskInData') === 2) {
        const matte = dict.numbers('Matte') ?? [0, 0, 0];
        unmatte(pixels.data, matte.length === 1 ? Array(3).fill(matte[0]) : matte);
      }
    }
    return pixels;
  }

  private colors(stream: Stream, resources: Dict | undefined): { samples: Samples; pixels: Pixels } {
    const { dict } = stream;
    const own = dict.value('ColorSpace');
    let space = own === null ? undefined : makeColorSpace(own, resources, this.file.data);
    const samples = this.samples(stream, space?.components, dict.number('BitsPerComponent') ?? 8);
    if (space && space.components !== samples.components) this.report('a picture has another number of colours than the file says');
    if (space?.components !== samples.components) space = makeColorSpace(samples.space ?? deviceSpace(samples.components), resources, this.file.data);
    const { width, height } = samples;
    const data = new Uint8ClampedArray(width * height * 4);
    space!.fill(samples.data, samples.bits, dict.numbers('Decode'), data);
    return { samples, pixels: { width, height, data } };
  }

  /** The mask's grey says how opaque the picture is. */
  private softMask(stream: Stream, resources: Dict | undefined): Pixels {
    const grey = this.colors(stream, resources).pixels;
    for (let i = 0; i < grey.data.length; i += 4) grey.data[i + 3] = grey.data[i]!;
    return grey;
  }

  private samples(stream: Stream, components: number | undefined, depth: number): Samples {
    const { dict } = stream;
    const { bytes, picture, damaged } = this.file.unfilter(stream);
    const lost = (): void => this.report('a picture is damaged; a part of it is missing');
    if (damaged) lost();
    let width = whole(dict.number('Width'));
    let height = whole(dict.number('Height'));
    if (picture && /^(DCT|DCTDecode)$/.test(picture.filter)) {
      const jpeg = decodeJpeg(bytes, picture.parms?.number('ColorTransform'), lost);
      return { ...jpeg, bits: 8 };
    }
    if (picture?.filter === 'JPXDecode') return fromJpx(decodeJpx(bytes, lost), components);
    if (!width || !height || width * height > MOST_PIXELS) throw new Error('picture: its size makes no sense');
    if (picture?.filter === 'JBIG2Decode') {
      const globals = picture.parms?.stream('JBIG2Globals');
      const page = decodeJbig2(bytes, globals && this.file.data(globals));
      ({ width, height } = page);
      // JBIG2 says 1 for black, PDF 0.
      return { width, height, components: 1, bits: 1, data: unpack(page.data.map((byte) => ~byte), width, height, 1, 1) };
    }
    if (picture) {
      const { parms } = picture;
      const columns = parms?.number('Columns') ?? 1728;
      const options = { k: parms?.number('K') ?? 0, columns, rows: parms?.number('Rows') ?? height };
      const flags = { endOfLine: parms?.bool('EndOfLine') ?? false, encodedByteAlign: parms?.bool('EncodedByteAlign') ?? false, endOfBlock: parms?.bool('EndOfBlock') ?? true, blackIs1: parms?.bool('BlackIs1') ?? false };
      const lines = decodeCcitt(bytes, { ...options, ...flags });
      const stride = (columns + 7) >> 3;
      if (lines.length < stride * height) lost();
      return { width, height, components: 1, bits: 1, data: unpack(lines, width, height, 1, 1, stride) };
    }
    const count = components ?? 1;
    // Two bytes less can be a line break that a writer took for its own; more is a part of the picture.
    if (bytes.length + 2 < ((width * count * depth + 7) >> 3) * height) lost();
    return { width, height, components: count, bits: depth, data: unpack(bytes, width, height, count, depth) };
  }
}

const whole = (value: number | undefined): number => Math.max(0, Math.trunc(value ?? 0));
const deviceSpace = (components: number): Name => Name.of(components === 1 ? 'DeviceGray' : components === 4 ? 'DeviceCMYK' : 'DeviceRGB');

/** `wanted` is what the PDF's own colour space asks for: channels beyond it are opacity. */
function fromJpx({ width, height, components, data, colour, alpha }: ReturnType<typeof decodeJpx>, wanted?: number): Samples {
  if (wanted === components) return { width, height, components, bits: 8, data };
  if (alpha === undefined && (components === 1 || components === 3 || components === 4)) {
    return { width, height, components, bits: 8, data, ...(colour === 'cmyk' ? { space: Name.of('DeviceCMYK') } : {}) };
  }
  // Colours and opacity apart.
  const colors = components > 3 ? 3 : components === 2 ? 1 : Math.min(components, 3);
  const own = new Uint8Array(width * height * colors);
  const opacity = new Uint8Array(width * height).fill(255);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0, to = 0; c < components && to < colors; c++) if (c !== alpha) own[i * colors + to++] = data[i * components + c]!;
    if (alpha !== undefined) opacity[i] = data[i * components + alpha]!;
  }
  return { width, height, components: colors, bits: 8, data: own, ...(alpha === undefined ? {} : { alpha: opacity }) };
}

/** Packed rows to one number for each sample; missing rows stay 0. */
function unpack(bytes: Uint8Array, width: number, height: number, components: number, bits: number, stride?: number): Uint8Array | Uint16Array {
  const perRow = width * components;
  const row = stride ?? (perRow * bits + 7) >> 3;
  if (bits === 8) {
    if (bytes.length >= perRow * height && row === perRow) return bytes.subarray(0, perRow * height);
    const full = new Uint8Array(perRow * height);
    full.set(bytes.subarray(0, full.length));
    return full;
  }
  const out = bits === 16 ? new Uint16Array(perRow * height) : new Uint8Array(perRow * height);
  const mask = (1 << bits) - 1;
  for (let y = 0, to = 0; y < height; y++) {
    const from = y * row;
    if (bits === 16) for (let x = 0; x < perRow; x++) out[to++] = ((bytes[from + x * 2] ?? 0) << 8) | (bytes[from + x * 2 + 1] ?? 0);
    else if (bits === 1) for (let x = 0; x < perRow; x++) out[to++] = ((bytes[from + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
    else for (let x = 0; x < perRow; x++) out[to++] = ((bytes[from + ((x * bits) >> 3)] ?? 0) >> (8 - bits - ((x * bits) & 7))) & mask;
  }
  return out;
}

function colorKey({ components, data: samples }: Samples, ranges: PdfValue[], data: Uint8ClampedArray): void {
  if (!ranges.every((value): value is number => typeof value === 'number') || ranges.length < components * 2) return;
  for (let i = 0, pixel = 3; pixel < data.length; i += components, pixel += 4) {
    let hidden = true;
    for (let c = 0; c < components && hidden; c++) hidden = samples[i + c]! >= ranges[c * 2]! && samples[i + c]! <= ranges[c * 2 + 1]!;
    if (hidden) data[pixel] = 0;
  }
}

/** Gives a picture the opacity of a mask, at the finer of the two sizes. */
function withAlpha(picture: Pixels, mask: Pixels, matte?: number[]): Pixels {
  const larger = mask.width > picture.width || mask.height > picture.height;
  const base = larger ? enlarge(picture, Math.max(mask.width, picture.width), Math.max(mask.height, picture.height)) : picture;
  const { width, height, data } = base;
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * mask.height) / height) * mask.width;
    for (let x = 0; x < width; x++) data[(y * width + x) * 4 + 3] = mask.data[(row + Math.floor((x * mask.width) / width)) * 4 + 3]!;
  }
  if (matte && matte.length === 3) unmatte(data, matte);
  return base;
}

/** The picture was blended with a colour beforehand (11.6.5.2); take that out again. */
function unmatte(data: Uint8ClampedArray, matte: number[]): void {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]! / 255;
    if (alpha) for (let c = 0; c < 3; c++) data[i + c] = matte[c]! * 255 + (data[i + c]! - matte[c]! * 255) / alpha;
  }
}

function enlarge({ width, height, data }: Pixels, newWidth: number, newHeight: number): Pixels {
  if (newWidth * newHeight > MOST_PIXELS) throw new Error('picture: its mask is too large');
  const from = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const out = new Uint32Array(newWidth * newHeight);
  for (let y = 0; y < newHeight; y++) {
    const row = Math.floor((y * height) / newHeight) * width;
    for (let x = 0; x < newWidth; x++) out[y * newWidth + x] = from[row + Math.floor((x * width) / newWidth)]!;
  }
  return { width: newWidth, height: newHeight, data: new Uint8ClampedArray(out.buffer) };
}

/** Half the size, each pixel the mean of four: a scan drawn small stays readable, where a canvas alone would drop lines. */
export function halve({ width, height, data }: Pixels): Pixels {
  const w = Math.max(1, width >> 1);
  const h = Math.max(1, height >> 1);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const top = y * 2 * width * 4;
    const under = Math.min(y * 2 + 1, height - 1) * width * 4;
    for (let x = 0; x < w; x++) {
      const left = x * 8;
      const right = Math.min(x * 2 + 1, width - 1) * 4;
      const at = (y * w + x) * 4;
      const a = data[top + left + 3]!, b = data[top + right + 3]!, c = data[under + left + 3]!, d = data[under + right + 3]!;
      const alpha = a + b + c + d;
      if (alpha === 1020) for (let i = 0; i < 3; i++) out[at + i] = (data[top + left + i]! + data[top + right + i]! + data[under + left + i]! + data[under + right + i]!) / 4;
      else if (alpha) for (let i = 0; i < 3; i++) out[at + i] = (data[top + left + i]! * a + data[top + right + i]! * b + data[under + left + i]! * c + data[under + right + i]! * d) / alpha;
      out[at + 3] = alpha / 4;
    }
  }
  return { width: w, height: h, data: out };
}
