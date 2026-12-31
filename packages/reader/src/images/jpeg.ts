export interface JpegHeader {
  width: number;
  height: number;
  components: number;
  bitsPerComponent: number;
  adobeTransform?: number;
}

export interface JpegPicture {
  width: number;
  height: number;
  components: 1 | 3 | 4;
  data: Uint8Array;
}

function invalid(reason: string): never {
  throw new Error('JPEG: ' + reason);
}

function word(bytes: Uint8Array, at: number): number {
  return (bytes[at]! << 8) | bytes[at + 1]!;
}

// T.81 B.1.1. Keep the last FF of a fill run and skip stuffed FFs.
function markerAtOrAfter(data: Uint8Array, from: number): number {
  let at = from;
  while ((at = data.indexOf(0xff, at)) !== -1 && at + 1 < data.length) {
    const code = data[at + 1]!;
    if (code !== 0 && code !== 0xff) return at;
    at += code === 0 ? 2 : 1;
  }
  return data.length;
}

function restart(code: number): boolean {
  return code >= 0xd0 && code <= 0xd7;
}

class Markers {
  position = 0;

  constructor(readonly data: Uint8Array) {}

  start(): boolean {
    while (this.position < this.data.length) {
      const at = markerAtOrAfter(this.data, this.position);
      this.position = at + 2;
      if (this.data[at + 1] === 0xd8) return true;
    }
    return false;
  }

  next(): { code: number; body: Uint8Array } | undefined {
    const data = this.data;
    while (this.position < data.length) {
      const at = markerAtOrAfter(data, this.position);
      if (at === data.length) return;
      const code = data[at + 1]!;
      this.position = at + 2;
      if (code === 0xd9 || code === 0xd8) return;
      if (restart(code) || code === 1 || code < 0xc0) continue;
      if (this.position + 2 > data.length) return;
      const length = word(data, this.position);
      if (length < 2) invalid('bad segment length');
      // A partial segment at EOF leaves earlier scans usable.
      if (this.position + length > data.length) return;
      const body = data.subarray(this.position + 2, this.position + length);
      this.position += length;
      return { code, body };
    }
  }
}

function isFrame(code: number): boolean {
  return code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc;
}

function isAdobe(body: Uint8Array): boolean {
  return body.length >= 12 && body[0] === 65 && body[1] === 100 &&
    body[2] === 111 && body[3] === 98 && body[4] === 101;
}

function frameHeader(body: Uint8Array): JpegHeader | undefined {
  const components = body[5];
  if (!components || body.length < 6 + 3 * components) return;
  return {
    width: word(body, 3),
    height: word(body, 1),
    components,
    bitsPerComponent: body[0]!,
  };
}

/** Stop at the first scan unless DNL must supply the height. */
export function readJpegHeader(data: Uint8Array): JpegHeader | undefined {
  const markers = new Markers(data);
  if (!markers.start()) return;
  let header: JpegHeader | undefined;
  let adobe: number | undefined;
  try {
    for (let segment; (segment = markers.next());) {
      const { code, body } = segment;
      if (isFrame(code)) {
        header = frameHeader(body);
        if (!header) return;
      } else if (code === 0xee && isAdobe(body)) {
        adobe = body[11];
      } else if (code === 0xda && header?.height) {
        break;
      } else if (code === 0xdc && header && body.length === 2) {
        header.height ||= word(body, 0);
        break;
      }
    }
  } catch {
    return;
  }
  if (header && adobe !== undefined) header.adobeTransform = adobe;
  return header;
}

// T.81 Figure A.6, zigzag position to row-major coefficient index.
const zigzag = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

interface Huffman {
  prefix: Uint16Array;
  limit: Int32Array;
  offset: Int32Array;
  symbols: Uint8Array;
}

class Tables {
  quant: Uint16Array[] = [];
  dc: Huffman[] = [];
  ac: Huffman[] = [];

  // T.81 B.2.4.1
  defineQuant(body: Uint8Array): void {
    let at = 0;
    while (at < body.length) {
      const spec = body[at++]!;
      const size = 1 + (spec >> 4);
      const id = spec & 15;
      if (size > 2 || id > 3 || at + 64 * size > body.length) invalid('bad DQT');
      const table = new Uint16Array(64);
      for (let i = 0; i < 64; i++, at += size) {
        const value = size === 1 ? body[at]! : word(body, at);
        if (!value) invalid('zero quantizer');
        table[zigzag[i]!] = value;
      }
      this.quant[id] = table;
    }
  }

  // T.81 C.2. Codes of a given length form one contiguous range.
  defineHuffman(body: Uint8Array): void {
    let at = 0;
    while (at < body.length) {
      const spec = body[at++]!;
      if ((spec >> 4) > 1 || (spec & 15) > 3 || at + 16 > body.length) invalid('bad DHT');
      const prefix = new Uint16Array(256);
      const limit = new Int32Array(17);
      const offset = new Int32Array(17);
      const start = at + 16;
      let count = 0;
      let code = 0;
      for (let length = 1; length <= 16; length++) {
        const n = body[at++]!;
        offset[length] = count - code;
        limit[length] = code + n;
        if (code + n >= 1 << length || count + n > 256 || start + count + n > body.length) {
          invalid('invalid Huffman codes');
        }
        if (length <= 8) {
          const span = 1 << (8 - length);
          for (let i = 0; i < n; i++) {
            const key = (code + i) * span;
            prefix.fill((length << 8) | body[start + count + i]!, key, key + span);
          }
        }
        count += n;
        code = (code + n) * 2;
      }
      at = start + count;
      const tables = spec & 16 ? this.ac : this.dc;
      tables[spec & 3] = { prefix, limit, offset, symbols: body.subarray(start, at) };
    }
  }
}

// A damaged entropy segment can only be resumed at a restart marker (T.81 F.2).
const damaged = Symbol('damaged entropy segment');

class Bits {
  private buffer = 0;
  private left = 0;

  constructor(private data: Uint8Array, public position: number) {}

  private append(): boolean {
    const byte = this.data[this.position];
    if (byte === undefined) return false;
    if (byte === 255) {
      if (this.data[this.position + 1] !== 0) return false;
      this.position++;
    }
    this.position++;
    this.buffer = (this.buffer << 8) | byte;
    this.left += 8;
    return true;
  }

  read(count: number): number {
    while (this.left < count) {
      if (!this.append()) throw damaged;
    }
    this.left -= count;
    return (this.buffer >>> this.left) & ((1 << count) - 1);
  }

  signed(size: number): number {
    if (size === 0) return 0;
    const value = this.read(size);
    return value < 1 << (size - 1) ? value + 1 - (1 << size) : value;
  }

  symbol(table: Huffman): number {
    if (this.left >= 8 || this.append()) {
      const entry = table.prefix[(this.buffer >>> (this.left - 8)) & 255]!;
      if (entry) {
        this.left -= entry >>> 8;
        return entry & 255;
      }
    }
    let code = 0;
    for (let length = 1; length <= 16; length++) {
      code = code * 2 + this.read(1);
      if (code < table.limit[length]!) return table.symbols[code + table.offset[length]!]!;
    }
    throw damaged;
  }

  nextRestart(): number | undefined {
    this.left = 0;
    while (this.position < this.data.length) {
      this.position = markerAtOrAfter(this.data, this.position);
      const code = this.data[this.position + 1];
      if (code === undefined || (code >= 0xc0 && !restart(code))) return;
      this.position += 2;
      if (restart(code)) return code - 0xd0;
    }
  }
}

interface Component {
  id: number;
  h: number;
  v: number;
  width: number;
  height: number;
  blockStride: number;
  coefficients: Int16Array;
  quantId: number;
  quant?: Uint16Array;
  approximation: Int8Array;
}

interface Frame {
  width: number;
  height: number;
  precision: number;
  progressive: boolean;
  maxH: number;
  maxV: number;
  columns: number;
  rows: number;
  components: Component[];
}

function makeFrame(code: number, body: Uint8Array, data: Uint8Array): Frame {
  if (code >= 0xc9) invalid('arithmetic coding not supported');
  if (code === 0xc3 || code === 0xc7) invalid('lossless coding not supported');
  if (code > 0xc2) invalid('hierarchical coding not supported');
  const header = frameHeader(body);
  if (!header) invalid('bad frame header');
  const { width, bitsPerComponent: precision, components: count } = header;
  // T.81 B.2.5. DNL after the first scan supplies the missing line count.
  const height = header.height || readJpegHeader(data)?.height;
  if (!width || !height) invalid('missing dimensions');
  if (width > 32767 || height > 32767 || width * height > 200_000_000) {
    invalid('image too large');
  }
  if (count !== 1 && count !== 3 && count !== 4) invalid('component count not supported');
  if (precision !== 8 && (precision !== 12 || code === 0xc0)) invalid('precision not supported');

  let maxH = 1;
  let maxV = 1;
  const factors: Pick<Component, 'id' | 'h' | 'v' | 'quantId'>[] = [];
  for (let i = 6; i < 6 + count * 3; i += 3) {
    const id = body[i]!;
    const h = body[i + 1]! >> 4;
    const v = body[i + 1]! & 15;
    const quantId = body[i + 2]!;
    if (h < 1 || h > 4 || v < 1 || v > 4 || quantId > 3) invalid('bad frame component');
    if (factors.some(c => c.id === id)) invalid('duplicate frame component');
    factors.push({ id, h, v, quantId });
    maxH = Math.max(h, maxH);
    maxV = Math.max(v, maxV);
  }

  const columns = Math.ceil(width / (8 * maxH));
  const rows = Math.ceil(height / (8 * maxV));
  // Include MCU padding and the interleaved output in the working set.
  const blocks = factors.reduce((sum, c) => sum + columns * rows * c.h * c.v, 0);
  if (blocks * 64 * 2 + width * height * count > 2 ** 31) invalid('image too large');
  const components = factors.map(c => ({
    ...c,
    width: Math.ceil(width * c.h / maxH),
    height: Math.ceil(height * c.v / maxV),
    blockStride: columns * c.h,
    coefficients: new Int16Array(0),
    approximation: new Int8Array(64).fill(-1),
  }));
  return { width, height, precision, progressive: code === 0xc2, maxH, maxV, columns, rows, components };
}

interface ScanComponent {
  component: Component;
  dc?: Huffman;
  ac?: Huffman;
  predictor: number;
}

interface Scan {
  parts: ScanComponent[];
  first: number;
  last: number;
  high: number;
  low: number;
  eob: number;
}

function readScan(frame: Frame, tables: Tables, body: Uint8Array): Scan {
  const count = body[0];
  if (!count || count > frame.components.length || body.length !== 4 + count * 2) {
    invalid('bad scan header');
  }
  const first = body[body.length - 3]!;
  let last = body[body.length - 2]!;
  const high = body[body.length - 1]! >> 4;
  const low = body[body.length - 1]! & 15;
  if (frame.progressive) {
    if (last > 63 || first > last || (first === 0 ? last !== 0 : count !== 1) ||
        low > 13 || high > 13 || (high !== 0 && high !== low + 1)) {
      invalid('bad progressive scan');
    }
  } else if (!first && !last && !high && !low) {
    // Some sequential encoders leave the unused spectral selection fields zero.
    last = 63;
  } else if (first !== 0 || last !== 63 || high || low) {
    invalid('bad sequential scan');
  }

  const previous = high === 0 ? -1 : high;
  const parts: ScanComponent[] = [];
  for (let i = 1; i <= count * 2; i += 2) {
    const component = frame.components.find(c => c.id === body[i]);
    if (!component) invalid('unknown scan component');
    const selector = body[i + 1]!;
    const dc = tables.dc[selector >> 4];
    const ac = tables.ac[selector & 15];
    if ((!first && !high && !dc) || (last && !ac)) invalid('missing Huffman table');
    // B.2.4.1. Later redefinitions apply only to components that have yet to start.
    component.quant ??= tables.quant[component.quantId];
    if (!component.quant) invalid('missing quantization table');
    for (let k = first; k <= last; k++) {
      if (component.approximation[k] !== previous) invalid('invalid scan order');
      component.approximation[k] = low;
    }
    parts.push({ component, dc, ac, predictor: 0 });
  }
  return { parts, first, last, high, low, eob: 0 };
}

function readDC(bits: Bits, part: ScanComponent, low: number): number {
  const size = bits.symbol(part.dc!);
  if (size > 15) throw damaged;
  part.predictor += bits.signed(size);
  const value = part.predictor * (1 << low);
  if (value < -32768 || value > 32767) throw damaged;
  return value;
}

// T.81 F.2.2 and G.1.2.2. Only progressive scans can span blocks with one EOB.
function readAC(bits: Bits, table: Huffman, scan: Scan, block: Int16Array, base: number): void {
  if (scan.eob) {
    scan.eob--;
    return;
  }
  let k = scan.first || 1;
  while (k <= scan.last) {
    const symbol = bits.symbol(table);
    const run = symbol >> 4;
    const size = symbol & 15;
    if (size) {
      k += run;
      if (k > scan.last || size + scan.low > 15) throw damaged;
      block[base + zigzag[k++]!] = bits.signed(size) << scan.low;
    } else if (run === 15) {
      k += 16;
      if (k > scan.last + 1) throw damaged;
    } else {
      if (run && !scan.first) throw damaged;
      scan.eob = (1 << run) + bits.read(run) - 1;
      return;
    }
  }
}

// T.81 G.1.2.3. Runs count only zeros. Previously significant coefficients
// still consume correction bits, including inside an end-of-band run.
function refineAC(bits: Bits, table: Huffman, scan: Scan, block: Int16Array, base: number): void {
  const step = 1 << scan.low;
  let k = scan.first;
  while (k <= scan.last) {
    let zeros = 0;
    let newValue = 0;
    if (!scan.eob) {
      const symbol = bits.symbol(table);
      zeros = symbol >> 4;
      const size = symbol & 15;
      if (size === 1) {
        newValue = bits.read(1) ? step : -step;
      } else if (size !== 0) {
        throw damaged;
      } else if (zeros === 15) {
        zeros = 16;
      } else {
        scan.eob = (1 << zeros) + bits.read(zeros);
      }
    }
    while (k <= scan.last) {
      const index = base + zigzag[k++]!;
      const value = block[index]!;
      if (value) {
        if (bits.read(1)) block[index] = value + (value > 0 ? step : -step);
      } else if (!scan.eob) {
        if (zeros === 0) {
          block[index] = newValue;
          newValue = 0;
          break;
        }
        if (--zeros === 0 && !newValue) break;
      }
    }
    if (scan.eob) {
      scan.eob--;
      return;
    }
    if (zeros || newValue) throw damaged;
  }
}

function decodeBlock(bits: Bits, scan: Scan, part: ScanComponent, base: number, scratch: Int16Array): void {
  const block = part.component.coefficients;
  if (!scan.first && scan.last) {
    // Commit only complete sequential blocks so a short last block stays neutral.
    scratch.fill(0);
    scratch[0] = readDC(bits, part, 0);
    readAC(bits, part.ac!, scan, scratch, 0);
    block.set(scratch, base);
  } else if (!scan.first) {
    block[base] = scan.high ? block[base]! | (bits.read(1) << scan.low) : readDC(bits, part, scan.low);
  } else if (scan.high) {
    refineAC(bits, part.ac!, scan, block, base);
  } else {
    readAC(bits, part.ac!, scan, block, base);
  }
}

function decodeScan(markers: Markers, frame: Frame, scan: Scan, interval: number, lost: () => void): void {
  const bits = new Bits(markers.data, markers.position);
  const scratch = new Int16Array(64);
  for (const { component } of scan.parts) {
    if (!component.coefficients.length) {
      const blocks = component.blockStride * frame.rows * component.v;
      component.coefficients = new Int16Array(blocks * 64);
    }
  }
  // T.81 A.2. In a non-interleaved scan an MCU is one block without MCU padding.
  const single = scan.parts.length === 1 ? scan.parts[0] : undefined;
  const columns = single ? Math.ceil(single.component.width / 8) : frame.columns;
  const rows = single ? Math.ceil(single.component.height / 8) : frame.rows;
  const total = rows * columns;
  let start = 0;
  let expected = 0;
  while (start < total) {
    const end = interval ? Math.min(start + interval, total) : total;
    try {
      for (let mcu = start; mcu < end; mcu++) {
        const x = mcu % columns;
        const y = Math.floor(mcu / columns);
        if (single) {
          decodeBlock(bits, scan, single, (y * single.component.blockStride + x) * 64, scratch);
        } else {
          for (const part of scan.parts) {
            const { h, v, blockStride } = part.component;
            for (let dy = 0; dy < v; dy++) {
              let base = ((y * v + dy) * blockStride + x * h) * 64;
              for (let dx = 0; dx < h; dx++, base += 64) {
                decodeBlock(bits, scan, part, base, scratch);
              }
            }
          }
        }
      }
    } catch (error) {
      if (error !== damaged) throw error;
      lost();
    }
    if (end === total) break;
    const found = bits.nextRestart();
    if (found === undefined) {
      lost();
      break;
    }
    // T.81 D.2. A gap in the modulo-eight sequence indicates lost intervals.
    const gap = (found - expected + 8) % 8;
    if (gap) lost();
    start = end + gap * interval;
    expected = (found + 1) % 8;
    scan.eob = 0;
    for (const part of scan.parts) part.predictor = 0;
  }
  markers.position = bits.position;
}

// T.81 A.3.3. Mirrored outputs share the even terms and negate the odd terms.
function weight(k: number): number {
  return Math.cos(k * Math.PI / 16) / 2;
}

const c1 = weight(1), c2 = weight(2), c3 = weight(3), c4 = weight(4);
const c5 = weight(5), c6 = weight(6), c7 = weight(7);

function inverseColumns(input: Float64Array, transposed: Float64Array): void {
  for (let i = 0; i < 8; i++) {
    const out = i * 8;
    const a = input[i]!, b = input[i + 8]!, c = input[i + 16]!, d = input[i + 24]!;
    const e = input[i + 32]!, f = input[i + 40]!, g = input[i + 48]!, h = input[i + 56]!;
    if (!(b || c || d || e || f || g || h)) {
      transposed.fill(c4 * a, out, out + 8);
      continue;
    }
    const sum = (a + e) * c4;
    const difference = (a - e) * c4;
    const u = c * c2 + g * c6;
    const v = c * c6 - g * c2;
    const odd0 = b * c1 + d * c3 + f * c5 + h * c7;
    const odd1 = b * c3 - d * c7 - f * c1 - h * c5;
    const odd2 = b * c5 - d * c1 + f * c7 + h * c3;
    const odd3 = b * c7 - d * c5 + f * c3 - h * c1;
    transposed[out] = sum + u + odd0;
    transposed[out + 1] = difference + v + odd1;
    transposed[out + 2] = difference - v + odd2;
    transposed[out + 3] = sum - u + odd3;
    transposed[out + 4] = sum - u - odd3;
    transposed[out + 5] = difference - v - odd2;
    transposed[out + 6] = difference + v - odd1;
    transposed[out + 7] = sum + u - odd0;
  }
}

function clamp(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function sample(value: number, shift: number): number {
  // Damaged 16-bit quantizers can push the IDCT beyond signed 32-bit range.
  return clamp(128 + Math.floor(Math.round(value) / (1 << shift)));
}

class InverseDct {
  private values = new Float64Array(64);
  private work = new Float64Array(64);

  write(component: Component, base: number, shift: number, output: Uint8Array, x: number): void {
    const { coefficients, quant, width } = component;
    const n = Math.min(width - x, 8);
    const values = this.values;
    let hasAC = false;
    for (let i = 1; i < 64; i++) {
      const value = coefficients[base + i]!;
      if (value) hasAC = true;
      values[i] = value * quant![i]!;
    }
    values[0] = coefficients[base]! * quant![0]!;
    if (!hasAC) {
      const value = sample(values[0] / 8, shift);
      for (let y = 0; y < 8; y++, x += width) output.fill(value, x, x + n);
      return;
    }
    inverseColumns(values, this.work);
    inverseColumns(this.work, values);
    for (let y = 0; y < 8; y++, x += width) {
      for (let i = 0; i < n; i++) {
        output[x + i] = sample(values[8 * y + i]!, shift);
      }
    }
  }
}

// Keep only two adjacent strips of samples for vertical interpolation.
class Plane {
  private strips: Uint8Array[];
  private stripNumbers = [-1, -1];
  private left: Uint16Array;
  private fraction: Float64Array;

  constructor(private frame: Frame, private component: Component, private dct: InverseDct) {
    const size = 8 * component.width;
    this.strips = [new Uint8Array(size), new Uint8Array(size)];
    this.left = new Uint16Array(frame.width);
    this.fraction = new Float64Array(frame.width);
    for (let x = 0; x < frame.width; x++) {
      const source = Math.max(0, Math.min(component.width - 1, (x + 0.5) * component.h / frame.maxH - 0.5));
      this.left[x] = Math.floor(source);
      this.fraction[x] = source - this.left[x]!;
    }
  }

  private row(y: number): Uint8Array {
    const index = y >> 3;
    const slot = index & 1;
    const strip = this.strips[slot]!;
    const component = this.component;
    if (this.stripNumbers[slot] !== index) {
      let base = index * component.blockStride * 64;
      for (let x = 0; x < component.width; x += 8, base += 64) {
        this.dct.write(component, base, this.frame.precision - 8, strip, x);
      }
      this.stripNumbers[slot] = index;
    }
    const start = (y & 7) * component.width;
    return strip.subarray(start, start + component.width);
  }

  // At 2:1, triangle weights are 3/4 and 1/4. Alternate the tie direction
  // to avoid bias and round only once for the separable 2-D filter.
  private doubleWidth(near: Uint8Array, far: Uint8Array, output: Uint8Array, at: number): void {
    const { width, maxV, components } = this.frame;
    const vertical = this.component.v !== maxV;
    const shift = vertical ? 4 : 2;
    const evenBias = vertical ? 8 : 1;
    const oddBias = vertical ? 7 : 2;
    let middle = vertical ? 3 * near[0]! + far[0]! : near[0]!;
    let previous = middle;
    for (let x = 0; x < width; x += 2) {
      const i = Math.min((x >> 1) + 1, near.length - 1);
      const next = vertical ? 3 * near[i]! + far[i]! : near[i]!;
      output[at] = (3 * middle + previous + evenBias) >> shift;
      at += components.length;
      if (x + 1 < width) {
        output[at] = (3 * middle + next + oddBias) >> shift;
        at += components.length;
      }
      previous = middle;
      middle = next;
    }
  }

  writeRow(y: number, output: Uint8Array, at: number): void {
    const { width, maxH, maxV, components } = this.frame;
    const { height, h, v } = this.component;
    const step = components.length;
    const source = Math.max(0, Math.min(height - 1, (y + 0.5) * v / maxV - 0.5));
    const top = Math.floor(source);
    const t = source - top;
    const a = this.row(top);
    const b = t ? this.row(top + 1) : a;
    if (h === maxH && v === maxV) {
      for (let x = 0; x < width; x++, at += step) output[at] = a[x]!;
    } else if (h * 2 === maxH && (v === maxV || v * 2 === maxV)) {
      this.doubleWidth(t > 0.5 ? b : a, t > 0.5 ? a : b, output, at);
    } else {
      for (let x = 0; x < width; x++, at += step) {
        const i = this.left[x]!;
        const j = Math.min(i + 1, a.length - 1);
        const s = this.fraction[x]!;
        const upper = a[i]! + s * (a[j]! - a[i]!);
        const lower = b[i]! + s * (b[j]! - b[i]!);
        output[at] = Math.round(upper + t * (lower - upper));
      }
    }
  }
}

function convertColor(data: Uint8Array, step: number): void {
  for (let i = 0; i < data.length; i += step) {
    const y = data[i]!;
    const cb = data[i + 1]! - 128;
    const cr = data[i + 2]! - 128;
    const r = clamp(y + ((91881 * cr + 32768) >> 16));
    const g = clamp(y + ((32768 - 22554 * cb - 46802 * cr) >> 16));
    const b = clamp(y + ((116130 * cb + 32768) >> 16));
    // Adobe YCCK encodes the complements of C, M and Y as RGB. K passes through.
    data[i] = step === 4 ? 255 - r : r;
    data[i + 1] = step === 4 ? 255 - g : g;
    data[i + 2] = step === 4 ? 255 - b : b;
  }
}

function render(frame: Frame, transform: number | undefined): JpegPicture {
  const { width, height, components } = frame;
  const count = components.length as 1 | 3 | 4;
  const rgb = components.map(c => String.fromCharCode(c.id)).join('') === 'RGB';
  const mode = transform ?? (count === 3 && !rgb ? 1 : 0);
  if (mode !== 0 && mode !== 1 && !(mode === 2 && count === 4)) {
    invalid('color transform not supported');
  }
  const data = new Uint8Array(width * height * count);
  const dct = new InverseDct();
  const planes = components.map(c => c.quant ? new Plane(frame, c, dct) : undefined);
  if (planes.includes(undefined)) data.fill(128);
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < count; i++) planes[i]?.writeRow(y, data, y * width * count + i);
  }
  if (mode && count !== 1) convertColor(data, count);
  return { width, height, components: count, data };
}

/**
 * Return interleaved 8-bit samples before applying the PDF image's Decode array.
 * DecodeParms overrides Adobe APP14. By default only three-channel data is
 * transformed (YCbCr to RGB). Preserve the stored polarity of CMYK samples.
 * `lost` is called when a part of the picture is damaged or not there.
 */
export function decodeJpeg(data: Uint8Array, colorTransform?: number, lost: () => void = () => {}): JpegPicture {
  const markers = new Markers(data);
  if (!markers.start()) invalid('missing SOI');
  const tables = new Tables();
  let frame: Frame | undefined;
  let interval = 0;
  let adobe: number | undefined;
  let scanned = false;
  for (let segment; (segment = markers.next());) {
    const { code, body } = segment;
    if (isFrame(code)) {
      if (frame) invalid('multiple frames not supported');
      frame = makeFrame(code, body, data);
    } else if (code === 0xda) {
      if (!frame) invalid('scan before frame');
      if (!scanned && data[markers.position] === 255 && data[markers.position + 1] === 0xd9) {
        invalid('missing dimensions or scan data');
      }
      decodeScan(markers, frame, readScan(frame, tables, body), interval, lost);
      scanned = true;
    } else if (code === 0xdb) {
      tables.defineQuant(body);
    } else if (code === 0xc4) {
      tables.defineHuffman(body);
    } else if (code === 0xdd) {
      if (body.length !== 2) invalid('bad restart interval');
      interval = word(body, 0);
    } else if (code === 0xee && isAdobe(body)) {
      adobe = body[11];
    } else if (code === 0xde || code === 0xdf) {
      invalid('hierarchical coding not supported');
    } else if (code === 0xcc) {
      invalid('arithmetic coding not supported');
    } else if (code === 0xc8 || (code >= 0xf0 && code <= 0xfd)) {
      invalid('JPEG extension not supported');
    }
  }
  if (!frame || !scanned) invalid('missing frame or scan');
  // Every coefficient has to come, down to its last bit; a scan that is missing altogether leaves some out.
  if (frame.components.some(({ approximation }) => approximation.some((bit) => bit !== 0))) lost();
  return render(frame, colorTransform ?? adobe);
}
