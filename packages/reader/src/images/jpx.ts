export interface JpxPicture {
  width: number;
  height: number;
  components: number;
  bitsPerComponent: number;
  data: Uint8Array;
  colour?: 'grey' | 'rgb' | 'ycc' | 'cmyk' | 'icc';
  alpha?: number;
}

function fail(message: string): never {
  throw new Error('Jpx: ' + message);
}

function unsupported(feature: string): never {
  return fail(feature + ' not supported');
}

class Truncated extends Error {
  constructor() {
    super('Jpx: truncated input');
  }
}

class Reader {
  readonly bytes: Uint8Array;
  pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get left(): number {
    return this.bytes.length - this.pos;
  }

  byte(): number {
    if (!this.left) throw new Truncated();
    return this.bytes[this.pos++]!;
  }

  word(): number {
    return this.byte() * 256 + this.byte();
  }

  long(): number {
    return this.word() * 65536 + this.word();
  }

  take(size: number): Uint8Array {
    if (size < 0) fail('invalid length');
    if (size > this.left) throw new Truncated();
    this.pos += size;
    return this.bytes.subarray(this.pos - size, this.pos);
  }

  marker(code: number): boolean {
    if (this.bytes[this.pos] !== 255 || this.bytes[this.pos + 1] !== code) return false;
    this.pos += 2;
    return true;
  }
}

interface Precision {
  bits: number;
  signed: boolean;
}

function precision(value: number): Precision {
  const bits = (value & 127) + 1;
  if (bits > 16) unsupported('precision over 16 bits');
  return { bits, signed: value >= 128 };
}

interface PaletteColumn extends Precision {
  values: Uint16Array;
}

interface Mapping {
  source: number;
  column?: PaletteColumn;
}

interface Metadata {
  width?: number;
  height?: number;
  count?: number;
  depths?: Uint8Array;
  colour?: JpxPicture['colour'];
  palette?: PaletteColumn[];
  mapping?: Reader;
  definitions?: Reader;
}

function readPalette(input: Reader): PaletteColumn[] {
  const rows = input.word();
  const count = input.byte();
  if (!rows || rows > 1024 || !count) fail('invalid palette');
  const columns = Array.from({ length: count }, () => ({
    ...precision(input.byte()), values: new Uint16Array(rows),
  }));
  for (let row = 0; row < rows; row++) {
    for (const column of columns) {
      const value = column.bits > 8 ? input.word() : input.byte();
      const bias = column.signed ? 2 ** (column.bits - 1) : 0;
      column.values[row] = (value + bias) & (2 ** column.bits - 1);
    }
  }
  return columns;
}

// T.800 I.5, JP2 header superbox.
function readBox(type: string, input: Reader, meta: Metadata): void {
  switch (type) {
    case 'ihdr': {
      meta.height = input.long();
      meta.width = input.long();
      meta.count = input.word();
      const depth = input.byte();
      if (depth !== 255) meta.depths = Uint8Array.of(depth);
      if (input.byte() !== 7) unsupported('JP2 compression method');
      break;
    }
    case 'bpcc':
      meta.depths = input.bytes;
      break;
    case 'colr': {
      if (meta.colour) break;
      const method = input.byte();
      input.take(2);
      if (method === 2 || method === 3) meta.colour = 'icc';
      else if (method === 1) {
        const space = input.long();
        if (space === 16) meta.colour = 'rgb';
        else if (space === 17) meta.colour = 'grey';
        else if (space === 18) meta.colour = 'ycc';
        else if (space === 12) meta.colour = 'cmyk';
        else unsupported('enumerated colour space ' + space);
      } else unsupported('colour specification method');
      break;
    }
    case 'pclr':
      meta.palette = readPalette(input);
      break;
    case 'cmap':
      meta.mapping = input;
      break;
    case 'cdef':
      meta.definitions = input;
      break;
  }
}

function channelMapping(grid: Grid, meta: Metadata): Mapping[] {
  const input = meta.mapping;
  if (!input) {
    if (meta.palette) fail('missing palette mapping');
    return grid.components.map((_, source) => ({ source }));
  }
  const mapping: Mapping[] = [];
  while (input.left) {
    if (mapping.length >= 16384) fail('too many channels');
    const source = input.word();
    const kind = input.byte();
    const index = input.byte();
    if (kind > 1) unsupported('component mapping');
    const column = kind === 1 ? meta.palette?.[index] : undefined;
    if (kind && !column) fail('missing palette column');
    mapping.push({ source, column });
  }
  return mapping;
}

function boxes(input: Reader, meta: Metadata, header = false): Reader | undefined {
  let stream: Reader | undefined;
  while (input.left >= 8) {
    let length = input.long();
    const type = String.fromCharCode(...input.take(4));
    let size = length === 0 ? input.left : length - 8;
    if (length === 1) {
      length = input.long() * 4294967296 + input.long();
      if (!Number.isSafeInteger(length)) fail('invalid extended box length');
      size = length - 16;
    }
    const content = new Reader(input.take(Math.min(input.left, size)));
    if (header) readBox(type, content, meta);
    else if (type === 'jp2h') boxes(content, meta, true);
    else if (type === 'jp2c') {
      if (stream) unsupported('multiple codestreams');
      stream = content;
    }
  }
  return stream;
}

interface Component extends Precision {
  dx: number;
  dy: number;
}

interface Area {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Grid extends Area {
  tx: number;
  ty: number;
  tw: number;
  th: number;
  across: number;
  tiles: number;
  components: Component[];
}

function checkSize(width: number, height: number, count: number): void {
  if (!width || !height || !count || width > 16384 || height > 16384 ||
      width * height > 100_000_000 || count > 16384 || width * height * count > 16384 ** 2 * 4) {
    fail('invalid or excessive picture size');
  }
}

function readGrid(input: Reader, meta: Metadata): Grid {
  const profile = input.word();
  if (profile & 0xc000) unsupported('extended codestream capabilities');
  const x1 = input.long(), y1 = input.long(), x0 = input.long(), y0 = input.long();
  const tw = input.long(), th = input.long(), tx = input.long(), ty = input.long();
  const count = input.word();
  if (x1 <= x0 || y1 <= y0 || tx > x0 || ty > y0 || tx + tw <= x0 || ty + th <= y0) {
    fail('invalid reference grid');
  }
  checkSize(x1 - x0, y1 - y0, count);
  if (meta.width !== undefined && (meta.width !== x1 - x0 || meta.height !== y1 - y0 || meta.count !== count)) {
    fail('inconsistent JP2 image header');
  }
  const across = Math.ceil((x1 - tx) / tw);
  const tiles = across * Math.ceil((y1 - ty) / th);
  if (tiles > 65535) fail('invalid tile count');
  const components: Component[] = [];
  for (let i = 0; i < count; i++) {
    const depth = input.byte();
    if (meta.depths && meta.depths[meta.depths.length === 1 ? 0 : i] !== depth) {
      fail('inconsistent component precision');
    }
    const dx = input.byte(), dy = input.byte();
    if (!dx || !dy) fail('invalid component sampling');
    components.push({ ...precision(depth), dx, dy });
  }
  return { x0, y0, x1, y1, tx, ty, tw, th, across, tiles, components };
}

interface Coding {
  levels: number;
  blockWidth: number;
  blockHeight: number;
  style: number;
  reversible: boolean;
  precincts?: Uint8Array;
}

interface Order {
  progression: number;
  layers: number;
  mct: boolean;
  flags: number;
}

interface Change {
  order: number;
  startRes: number;
  endRes: number;
  startComp: number;
  endComp: number;
  endLayer: number;
}

interface Step {
  exponent: number;
  mantissa: number;
}

interface Quantization {
  guard: number;
  derived: boolean;
  steps: Step[];
}

class Settings {
  order?: Order;
  coding = new Map<number, Coding>();
  quant = new Map<number, Quantization>();
  shift = new Map<number, number>();
  changes: Change[] = [];
}

function readCoding(input: Reader, flags: number): Coding {
  const levels = input.byte();
  const w = input.byte() + 2, h = input.byte() + 2;
  const style = input.byte(), transform = input.byte();
  if (levels > 32 || w + h > 12) fail('invalid decomposition or code-block size');
  if (style > 63 || transform > 1 || flags > 7) unsupported('coding style');
  const precincts = flags & 1 ? input.take(levels + 1) : undefined;
  return {
    levels, blockWidth: 2 ** w, blockHeight: 2 ** h, style,
    reversible: transform === 1, precincts,
  };
}

function readQuantization(input: Reader): Quantization {
  const value = input.byte();
  const kind = value & 31;
  if (kind > 2) unsupported('quantization style');
  const steps: Step[] = [];
  while (input.left) {
    if (steps.length >= 97) fail('excess quantization steps');
    const step = kind === 0 ? input.byte() << 8 : input.word();
    steps.push({ exponent: step >> 11, mantissa: step & 2047 });
  }
  if (!steps.length || (kind === 1 && steps.length !== 1)) fail('invalid quantization steps');
  return { guard: value >> 5, derived: kind === 1, steps };
}

interface Part {
  body: Reader;
  packed?: Reader;
  changes: Change[];
}

interface Tile {
  settings: Settings;
  parts: Part[];
}

function join(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  let length = 0;
  for (const chunk of chunks) {
    if (!chunk) fail('missing data segment');
    length += chunk.length;
  }
  if (length > 64 * 1024 * 1024) fail('excessive segment length');
  const bytes = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, pos);
    pos += chunk.length;
  }
  return bytes;
}

// T.800 A.6 and A.7. The default style uses key -1, separate from component overrides.
function readMarker(code: number, input: Reader, count: number, settings: Settings, packed: Uint8Array[]): void {
  const index = () => count < 257 ? input.byte() : input.word();
  const component = () => {
    const i = index();
    if (i >= count) fail('invalid component index');
    return i;
  };
  switch (code) {
    case 0x52: {
      const flags = input.byte(), progression = input.byte(), layers = input.word(), mct = input.byte();
      if (progression > 4 || mct > 1) unsupported('progression or component transform');
      if (!layers) fail('zero layers');
      settings.order = { flags, progression, layers, mct: mct === 1 };
      settings.coding.set(-1, readCoding(input, flags));
      break;
    }
    case 0x53:
      settings.coding.set(component(), readCoding(input, input.byte()));
      break;
    case 0x5c:
    case 0x5d:
      settings.quant.set(code === 0x5c ? -1 : component(), readQuantization(input));
      break;
    case 0x5e: {
      const i = component();
      if (input.byte() !== 0) unsupported('ROI style');
      settings.shift.set(i, input.byte());
      break;
    }
    case 0x5f:
      while (input.left) {
        const startRes = input.byte(), startComp = component(), endLayer = input.word();
        const endRes = input.byte(), endComp = index() || (count === 256 ? 256 : 0);
        const order = input.byte();
        if (order > 4) unsupported('progression order');
        if (endComp > count || startComp >= endComp || startRes >= endRes || endRes > 33 ||
            !endLayer || settings.changes.length >= 65536) fail('invalid progression change');
        settings.changes.push({ order, startRes, endRes, startComp, endComp, endLayer });
      }
      break;
    case 0x60:
    case 0x61: {
      const i = input.byte();
      if (packed[i]) fail('duplicate packet header index');
      packed[i] = input.take(input.left);
      break;
    }
    case 0x55: // TLM
    case 0x57: // PLM
    case 0x58: // PLT
    case 0x63: // CRG
    case 0x64: // COM
      break;
    default:
      unsupported('marker FF' + code.toString(16));
  }
}

function marker(input: Reader): number {
  if (input.byte() !== 255) fail('missing marker');
  let code = input.byte();
  while (code === 255) code = input.byte();
  return code;
}

function segment(input: Reader): Reader {
  return new Reader(input.take(input.word() - 2));
}

function readTiles(input: Reader, grid: Grid, main: Settings, lost: () => void): Map<number, Tile> {
  const tiles = new Map<number, Tile>();
  const ppm: Uint8Array[] = [];
  let headers: Reader | undefined;
  let parts = 0, markers = 0, parameterBytes = 0;
  const parameters = (code: number, settings: Settings, packed: Uint8Array[]) => {
    const payload = segment(input);
    if (code >= 0x52 && code <= 0x5f) parameterBytes += payload.left;
    if (++markers > 500_000 || parameterBytes > 16 * 1024 * 1024) fail('excessive marker data');
    readMarker(code, payload, grid.components.length, settings, packed);
  };
  try {
    while (input.left) {
      const code = marker(input);
      if (code === 0xd9) break;
      if (code !== 0x90) {
        if (parts) fail('unexpected marker after tile');
        parameters(code, main, ppm);
        continue;
      }
      if (++parts > 262144) fail('excessive tile parts');
      if (ppm.length && !headers) headers = new Reader(join(ppm));
      const start = input.pos - 2;
      const sot = segment(input);
      const number = sot.word(), length = sot.long(), part = sot.byte();
      if (number >= grid.tiles) fail('invalid tile index');
      let tile = tiles.get(number);
      if (!tile) {
        tile = { settings: new Settings(), parts: [] };
        tiles.set(number, tile);
      }
      if (part !== tile.parts.length) fail('out-of-order tile part');
      const ppt: Uint8Array[] = [];
      for (;;) {
        const next = marker(input);
        if (next === 0x93) break;
        if (part && next !== 0x5f && next !== 0x61 && next !== 0x58 && next !== 0x64) {
          unsupported('changing coding parameters between tile parts');
        }
        parameters(next, tile.settings, ppt);
      }
      let size = length ? start + length - input.pos : input.left;
      if (!length && input.bytes[input.pos + size - 2] === 255 && input.bytes[input.pos + size - 1] === 217) {
        size -= 2;
      }
      const body = new Reader(input.take(Math.min(size, input.left)));
      let packed: Reader | undefined;
      if (headers) {
        const bytes = headers.long();
        packed = new Reader(headers.take(Math.min(bytes, headers.left)));
      } else if (ppt.length) packed = new Reader(join(ppt));
      tile.parts.push({ body, packed, changes: tile.settings.changes });
      tile.settings.changes = [];
    }
  } catch (error) {
    if (!(error instanceof Truncated)) throw error;
    lost();
  }
  return tiles;
}

class HeaderBits {
  private available = 0;
  private current = 0;
  private input: Reader;

  constructor(input: Reader) {
    this.input = input;
  }

  bit(): number {
    if (!this.available) {
      this.available = this.current === 255 ? 7 : 8;
      this.current = this.input.byte();
    }
    return (this.current >> --this.available) & 1;
  }

  read(count: number): number {
    let value = 0;
    while (count-- > 0) value = value * 2 + this.bit();
    return value;
  }

  finish(): void {
    if (this.current === 255) this.input.byte();
  }
}

// T.800 B.10. A node holds a lower bound until its value becomes known.
class TagTree {
  private widths: number[] = [];
  private levels: Uint32Array[] = [];

  constructor(width: number, height: number) {
    for (;;) {
      this.widths.push(width);
      this.levels.push(new Uint32Array(width * height));
      if (width === 1 && height === 1) break;
      width = (width + 1) >> 1;
      height = (height + 1) >> 1;
    }
  }

  read(bits: HeaderBits, x: number, y: number, threshold: number): number {
    let low = 0;
    for (let i = this.levels.length - 1; i >= 0; i--) {
      const level = this.levels[i]!;
      const index = (y >> i) * this.widths[i]! + (x >> i);
      const state = level[index]!;
      low = Math.max(low, state >>> 1);
      let known = state & 1;
      while (low < threshold && !known) {
        known = bits.bit();
        if (!known) low++;
      }
      level[index] = low * 2 + known;
      if (low >= threshold) break;
    }
    return low;
  }
}

interface CodeSegment {
  passes: number;
  chunks: Uint8Array[];
  partial?: boolean;
}

interface Block extends Area {
  zero: number;
  passes: number;
  lengthBits: number;
  segments: CodeSegment[];
}

interface Group {
  columns: number;
  inclusion: TagTree;
  zeros: TagTree;
  blocks: Block[];
}

interface Band extends Area {
  orientation: number;
  planes: number;
  delta: number;
  groups: Map<number, Group>;
}

interface Resolution extends Area {
  level: number;
  component: number;
  coding: Coding;
  shift: number;
  pw: number;
  ph: number;
  left: number;
  top: number;
  columns: number;
  layers: Uint16Array;
  bands: Band[];
  stepX: number;
  stepY: number;
}

class Budget {
  resolutions = 0;
  precincts = 0;
  blocks = 0;
  groups = 0;
  contributions = 0;
  work = 0;

  beginTile(): void {
    this.precincts = this.blocks = this.groups = this.contributions = 0;
  }

  spend(count: number): void {
    this.work += count;
    if (this.work > 100_000_000) fail('excessive packet processing');
  }
}

function scaled(area: Area, dx: number, dy: number): Area {
  return {
    x0: Math.ceil(area.x0 / dx), x1: Math.ceil(area.x1 / dx),
    y0: Math.ceil(area.y0 / dy), y1: Math.ceil(area.y1 / dy),
  };
}

function makeBand(area: Area, level: number, orientation: number, quant: Quantization,
                  component: Component, shift: number): Band {
  const horizontal = orientation & 1, vertical = orientation >> 1;
  const index = level ? (level - 1) * 3 + orientation : 0;
  const step = quant.steps[quant.derived ? 0 : index];
  if (!step) fail('missing quantization step');
  const exponent = step.exponent - (quant.derived ? Math.max(0, level - 1) : 0);
  const planes = quant.guard + exponent - 1 + shift;
  const delta = (1 + step.mantissa / 2048) * 2 ** (component.bits + horizontal + vertical - exponent);
  const bounds = level ? {
    x0: Math.ceil((area.x0 - horizontal) / 2), x1: Math.ceil((area.x1 - horizontal) / 2),
    y0: Math.ceil((area.y0 - vertical) / 2), y1: Math.ceil((area.y1 - vertical) / 2),
  } : area;
  return { ...bounds, orientation, planes, delta, groups: new Map() };
}

function resolve<T>(local: Map<number, T>, global: Map<number, T>, i: number): T {
  return local.get(i) ?? local.get(-1) ?? global.get(i) ?? global.get(-1) ?? fail('missing coding parameters');
}

function buildResolutions(grid: Grid, area: Area, main: Settings, local: Settings, budget: Budget): Resolution[][] {
  let total = 0;
  return grid.components.map((component, i) => {
    const coding = resolve(local.coding, main.coding, i);
    const quant = resolve(local.quant, main.quant, i);
    const shift = local.shift.get(i) ?? main.shift.get(i) ?? 0;
    const result: Resolution[] = [];
    for (let level = 0; level <= coding.levels; level++) {
      if (++total > 100_000 || ++budget.resolutions > 2_000_000) fail('excessive resolutions');
      const scale = 2 ** (coding.levels - level);
      const dx = component.dx * scale, dy = component.dy * scale;
      const bounds = scaled(area, dx, dy);
      const value = coding.precincts?.[level] ?? 255;
      const pw = 2 ** (value & 15), ph = 2 ** (value >> 4);
      if (level && (pw === 1 || ph === 1)) fail('invalid precinct size');
      const left = Math.floor(bounds.x0 / pw), top = Math.floor(bounds.y0 / ph);
      const columns = bounds.x1 === bounds.x0 ? 0 : Math.ceil(bounds.x1 / pw) - left;
      const rows = bounds.y1 === bounds.y0 ? 0 : Math.ceil(bounds.y1 / ph) - top;
      budget.precincts += columns * rows;
      if (budget.precincts > 4_000_000) fail('excessive precinct count');
      const bands = (level ? [1, 2, 3] : [0]).map(o => makeBand(bounds, level, o, quant, component, shift));
      result.push({
        ...bounds, coding, level, component: i, shift, pw, ph, left, top, columns, bands,
        layers: new Uint16Array(columns * rows), stepX: pw * dx, stepY: ph * dy,
      });
    }
    return result;
  });
}

function makeGroup(res: Resolution, band: Band, precinct: number, budget: Budget): Group | undefined {
  const divisor = res.level ? 2 : 1;
  const pw = res.pw / divisor, ph = res.ph / divisor;
  const px = (res.left + precinct % res.columns) * pw;
  const py = (res.top + Math.floor(precinct / res.columns)) * ph;
  const x0 = Math.max(band.x0, px), x1 = Math.min(band.x1, px + pw);
  const y0 = Math.max(band.y0, py), y1 = Math.min(band.y1, py + ph);
  if (x0 >= x1 || y0 >= y1) return;
  const bw = Math.min(pw, res.coding.blockWidth), bh = Math.min(ph, res.coding.blockHeight);
  const left = Math.floor(x0 / bw), top = Math.floor(y0 / bh);
  const columns = Math.ceil(x1 / bw) - left, rows = Math.ceil(y1 / bh) - top;
  budget.blocks += columns * rows;
  if (budget.blocks > 1_000_000 || ++budget.groups > 200_000) fail('excessive code-block count');
  const blocks: Block[] = [];
  for (let y = top * bh; y < y1; y += bh) {
    for (let x = left * bw; x < x1; x += bw) {
      blocks.push({
        x0: Math.max(x0, x), y0: Math.max(y0, y), x1: Math.min(x1, x + bw), y1: Math.min(y1, y + bh),
        zero: 0, passes: 0, lengthBits: 3, segments: [],
      });
    }
  }
  const group = { columns, blocks, inclusion: new TagTree(columns, rows), zeros: new TagTree(columns, rows) };
  band.groups.set(precinct, group);
  return group;
}

interface Packet {
  res: Resolution;
  precinct: number;
  layer: number;
}

interface Position extends Packet {
  x: number;
  y: number;
}

function before(a: Position, b: Position): boolean {
  return (a.y - b.y || a.x - b.x || a.res.component - b.res.component || a.res.level - b.res.level) < 0;
}

function sift(heap: Position[], i: number): void {
  const item = heap[i]!;
  while (2 * i + 1 < heap.length) {
    let next = 2 * i + 1;
    if (next + 1 < heap.length && before(heap[next + 1]!, heap[next]!)) next++;
    if (!before(heap[next]!, item)) break;
    heap[i] = heap[next]!;
    i = next;
  }
  heap[i] = item;
}

function position(item: Position, area: Area): void {
  const { res, precinct } = item;
  item.x = Math.max(area.x0, (res.left + precinct % res.columns) * res.stepX);
  item.y = Math.max(area.y0, (res.top + Math.floor(precinct / res.columns)) * res.stepY);
}

// T.800 B.12. Merge precinct origins in reference-grid order without scanning empty positions.
function* spatial(list: Resolution[], area: Area, layers: number, budget: Budget): Generator<Packet> {
  const heap: Position[] = list.map(res => ({ res, layer: 0, precinct: 0, x: 0, y: 0 }));
  for (const item of heap) position(item, area);
  for (let i = (heap.length >> 1) - 1; i >= 0; i--) sift(heap, i);
  while (heap.length) {
    budget.spend(1);
    const item = heap[0]!;
    const { res, precinct } = item;
    for (let layer = res.layers[precinct]!; layer < layers; layer++) {
      res.layers[precinct] = layer + 1;
      yield { res, precinct, layer };
    }
    if (++item.precinct === res.layers.length) {
      const last = heap.pop()!;
      if (!heap.length) break;
      heap[0] = last;
    } else position(item, area);
    sift(heap, 0);
  }
}

function* packets(resolutions: Resolution[][], area: Area, changes: Change[], budget: Budget): Generator<Packet> {
  for (const change of changes) {
    const { startComp, endComp, startRes, endRes, endLayer, order } = change;
    budget.spend((endComp - startComp) * (endRes - startRes));
    const rows: Resolution[][] = [];
    for (let r = startRes; r < endRes; r++) {
      const row: Resolution[] = [];
      for (let c = startComp; c < endComp; c++) {
        const res = resolutions[c]![r];
        if (res?.layers.length) row.push(res);
      }
      if (row.length) rows.push(row);
    }
    if (order < 2) {
      const groups = order === 0 ? [rows.flat()] : rows;
      for (const group of groups) {
        if (!group.length) continue;
        for (let layer = 0; layer < endLayer; layer++) {
          for (const res of group) {
            budget.spend(res.layers.length);
            for (let precinct = 0; precinct < res.layers.length; precinct++) {
              if (res.layers[precinct]! > layer) continue;
              res.layers[precinct] = layer + 1;
              yield { res, precinct, layer };
            }
          }
        }
      }
    } else if (order === 2) {
      for (const row of rows) yield* spatial(row, area, endLayer, budget);
    } else if (order === 3) {
      yield* spatial(rows.flat(), area, endLayer, budget);
    } else {
      for (let c = startComp; c < endComp; c++) {
        const list = resolutions[c]!.slice(startRes, endRes).filter(res => res.layers.length);
        yield* spatial(list, area, endLayer, budget);
      }
    }
  }
}

function passCount(bits: HeaderBits): number {
  if (!bits.bit()) return 1;
  if (!bits.bit()) return 2;
  const short = bits.read(2);
  if (short < 3) return 3 + short;
  const medium = bits.read(5);
  return medium < 31 ? 6 + medium : 37 + bits.read(7);
}

const BYPASS = 1, RESET = 2, TERMINATE = 4, CAUSAL = 8, SEGMENT_SYMBOL = 32;

interface Contribution {
  segment: CodeSegment;
  passes: number;
  length: number;
}

// T.800 D.6. In bypass mode the first ten passes share an MQ segment.
function lengths(bits: HeaderBits, block: Block, style: number, list: Contribution[], budget: Budget): void {
  let count = passCount(bits);
  if (block.passes + count > 900) fail('excessive coding passes');
  while (bits.bit()) {
    if (++block.lengthBits > 31) fail('invalid length code');
  }
  while (count > 0) {
    if (++budget.contributions > 2_000_000) fail('excessive code-block contributions');
    const pass = block.passes;
    let limit = 900;
    if (style & TERMINATE) limit = 1;
    else if (style & BYPASS) limit = pass < 10 ? 10 : pass % 3 === 0 ? 1 : 2;
    let current = block.segments[block.segments.length - 1];
    if (!current || (style & TERMINATE) || ((style & BYPASS) && pass >= 10 && pass % 3 !== 2)) {
      current = { passes: 0, chunks: [] };
      block.segments.push(current);
    }
    const passes = Math.min(count, limit - current.passes);
    if (passes <= 0) fail('invalid segment pass count');
    list.push({ segment: current, passes, length: bits.read(block.lengthBits + Math.floor(Math.log2(passes))) });
    block.passes += passes;
    count -= passes;
  }
}

function readPacket(packet: Packet, part: Part, flags: number, budget: Budget): void {
  const { res, layer, precinct } = packet;
  const { body } = part;
  if ((flags & 2) && body.marker(0x91)) body.take(4);
  const header = part.packed ?? body;
  const bits = new HeaderBits(header);
  const list: Contribution[] = [];
  if (bits.bit()) {
    for (const band of res.bands) {
      const group = band.groups.get(precinct) ?? makeGroup(res, band, precinct, budget);
      if (!group) continue;
      budget.spend(group.blocks.length);
      for (let i = 0; i < group.blocks.length; i++) {
        const block = group.blocks[i]!;
        if (block.passes) {
          if (!bits.bit()) continue;
        } else {
          const x = i % group.columns, y = Math.floor(i / group.columns);
          if (group.inclusion.read(bits, x, y, layer + 1) > layer) continue;
          block.zero = group.zeros.read(bits, x, y, 300);
          if (block.zero >= 300) fail('invalid zero bit-plane count');
        }
        lengths(bits, block, res.coding.style, list, budget);
      }
    }
  }
  bits.finish();
  if ((flags & 4) && !header.marker(0x92)) {
    if (header.left < 2) throw new Truncated();
    fail('missing EPH');
  }
  // Commit passes only once their packet header and corresponding body bytes exist.
  for (const { segment, length, passes } of list) {
    if (length && !body.left) throw new Truncated();
    const chunk = body.take(Math.min(body.left, length));
    segment.chunks.push(chunk);
    segment.passes += passes;
    if (chunk.length < length) {
      segment.partial = true;
      throw new Truncated();
    }
  }
}

function unpack(tile: Tile, main: Settings, area: Area, resolutions: Resolution[][], order: Order, budget: Budget, lost: () => void): void {
  const changes = main.changes.length ? main.changes : [{
    order: order.progression, startComp: 0, endComp: resolutions.length,
    startRes: 0, endRes: 33, endLayer: order.layers,
  }];
  let sequence = packets(resolutions, area, changes, budget);
  try {
    for (const part of tile.parts) {
      if (part.changes.length) sequence = packets(resolutions, area, part.changes, budget);
      while ((part.packed ?? part.body).left) {
        budget.spend(1);
        const packet = sequence.next();
        if (packet.done) fail('unexpected data after packets');
        if (packet.value.layer >= order.layers) fail('invalid progression layer');
        readPacket(packet.value, part, order.flags, budget);
      }
    }
  } catch (error) {
    if (!(error instanceof Truncated)) throw error;
    lost();
  }
}

// T.800 Table C.2, probability estimates and transitions.
const estimate = Uint16Array.of(
  0x5601, 0x3401, 0x1801, 0x0ac1, 0x0521, 0x0221, 0x5601, 0x5401,
  0x4801, 0x3801, 0x3001, 0x2401, 0x1c01, 0x1601, 0x5601, 0x5401,
  0x5101, 0x4801, 0x3801, 0x3401, 0x3001, 0x2801, 0x2401, 0x2201,
  0x1c01, 0x1801, 0x1601, 0x1401, 0x1201, 0x1101, 0x0ac1, 0x09c1,
  0x08a1, 0x0521, 0x0441, 0x02a1, 0x0221, 0x0141, 0x0111, 0x0085,
  0x0049, 0x0025, 0x0015, 0x0009, 0x0005, 0x0001, 0x5601,
);
const nextMps = Uint8Array.of(
  1, 2, 3, 4, 5, 38, 7, 8, 9, 10, 11, 12, 13, 29, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
  25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 45, 46,
);
const nextLps = Uint8Array.of(
  1, 6, 9, 12, 29, 33, 6, 14, 14, 14, 17, 18, 20, 21, 14, 14, 15, 16, 17, 18, 19, 19, 20,
  21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 46,
);

function reset(contexts: Uint8Array): void {
  contexts.fill(0);
  contexts[0] = 4;
  contexts[17] = 3;
  contexts[18] = 46;
}

// T.800 C.3. Both regular and predictable termination use the same virtual FF suffix.
class Decisions {
  private bytes: Uint8Array;
  private contexts: Uint8Array;
  private pos = 0;
  private a = 0x8000;
  private c = 0;
  private count = 0;
  readonly raw: boolean;
  padding = false;

  constructor(bytes: Uint8Array, contexts: Uint8Array, raw: boolean) {
    this.bytes = bytes;
    this.contexts = contexts;
    this.raw = raw;
    if (!raw) {
      this.c = (bytes[0] ?? 255) << 16;
      this.fill();
      this.c <<= 7;
      this.count -= 7;
    }
  }

  private fill(): void {
    if (this.pos + 1 >= this.bytes.length) this.padding = true;
    const next = this.bytes[this.pos + 1] ?? 255;
    const stuffed = (this.bytes[this.pos] ?? 255) === 255;
    if (stuffed && next > 0x8f) {
      this.c += 0xff00;
      this.count = 8;
    } else {
      this.pos++;
      this.c += next << (stuffed ? 9 : 8);
      this.count = stuffed ? 7 : 8;
    }
  }

  bit(context: number): number {
    if (this.raw) {
      if (!this.count) {
        if (this.pos >= this.bytes.length) this.padding = true;
        this.count = this.bytes[this.pos - 1] === 255 ? 7 : 8;
        this.c = this.bytes[this.pos++] ?? 255;
      }
      return (this.c >> --this.count) & 1;
    }
    const packed = this.contexts[context]!;
    const state = packed & 63;
    const qe = estimate[state]!;
    let decision = packed >> 6;
    let a = this.a - qe;
    const lower = (this.c >>> 16) < qe;
    const exchange = a < qe;
    if (lower) a = qe;
    else {
      this.c -= qe << 16;
      if (a >= 0x8000) {
        this.a = a;
        return decision;
      }
    }
    if (lower !== exchange) {
      this.contexts[context] = nextLps[state]! | ((packed & 64) ^ (state === 0 || state === 6 || state === 14 ? 64 : 0));
      decision ^= 1;
    } else this.contexts[context] = nextMps[state]! | (packed & 64);
    let shift = Math.clz32(a) - 16;
    this.a = a << shift;
    while (shift > this.count) {
      this.c <<= this.count;
      shift -= this.count;
      this.fill();
    }
    this.count -= shift;
    this.c <<= shift;
    return decision;
  }
}

// T.800 D.3, zero coding. The three neighbour counts occupy separate bit fields.
function zeroContexts(orientation: number): Uint8Array {
  const labels = new Uint8Array(128);
  for (let i = 0; i < labels.length; i++) {
    let h = i & 3, v = (i >> 2) & 3;
    const d = i >> 4;
    if (orientation === 1) [h, v] = [v, h];
    if (orientation === 3) {
      if (d < 2) labels[i] = 3 * d + Math.min(h + v, 2);
      else labels[i] = d === 2 && !h && !v ? 6 : d === 2 ? 7 : 8;
    } else if (h === 0) labels[i] = v ? (v === 1 ? 3 : 4) : Math.min(2, d);
    else if (h === 1) labels[i] = v ? 7 : d ? 6 : 5;
    else labels[i] = 8;
  }
  return labels;
}

const labels = [0, 1, 2, 3].map(zeroContexts);
const VISITED = 128, SIGNIFICANT = 256, REFINED = 512, ROI = 1024;

class BitPlanes {
  readonly stride: number;
  readonly values: Float32Array;
  private flags: Uint16Array;
  private signs: Int8Array;
  private labels: Uint8Array;
  private causal: boolean;
  private width: number;
  private height: number;
  private shift: number;
  private weight = 1;
  private foreground = 1;
  private inRoi = false;

  constructor(block: Block, band: Band, res: Resolution) {
    this.width = block.x1 - block.x0;
    this.height = block.y1 - block.y0;
    this.stride = this.width + 2;
    const size = this.stride * (this.height + 2);
    this.flags = new Uint16Array(size);
    this.signs = new Int8Array(size);
    this.values = new Float32Array(size);
    this.labels = labels[band.orientation]!;
    this.causal = !!(res.coding.style & CAUSAL);
    this.shift = res.shift;
  }

  private significant(bits: Decisions, i: number, first: boolean): void {
    const s = this.stride, signs = this.signs, flags = this.flags;
    let sign: number;
    if (bits.raw) sign = bits.bit(0);
    else {
      const h = Math.sign(signs[i - 1]! + signs[i + 1]!);
      const v = Math.sign(signs[i - s]! + (this.causal && Math.floor(i / s) % 4 === 0 ? 0 : signs[i + s]!));
      const context = h ? 12 + h * v : v ? 10 : 9;
      sign = bits.bit(context) ^ ((h || v) < 0 ? 1 : 0);
    }
    signs[i] = sign ? -1 : 1;
    this.values[i] = 1.5 * (this.inRoi ? this.foreground : this.weight);
    flags[i] = (flags[i]! & 127) | SIGNIFICANT | (this.inRoi ? ROI : 0);
    flags[i - 1]!++;
    flags[i + 1]!++;
    if (!first || !this.causal) {
      flags[i - s - 1]! += 16;
      flags[i - s]! += 4;
      flags[i - s + 1]! += 16;
    }
    flags[i + s - 1]! += 16;
    flags[i + s]! += 4;
    flags[i + s + 1]! += 16;
  }

  pass(bits: Decisions, pass: number, plane: number): void {
    const kind = pass % 3;
    this.inRoi = this.shift > 0 && plane >= this.shift;
    this.weight = 2 ** plane;
    this.foreground = 2 ** (plane - this.shift);
    const s = this.stride, flags = this.flags;
    for (let y = 0; y < this.height; y += 4) {
      const rows = Math.min(4, this.height - y);
      for (let x = 1; x <= this.width; x++) {
        const start = (y + 1) * s + x;
        let row = 0;
        if (kind === 0 && rows === 4 &&
            !(flags[start]! | flags[start + s]! | flags[start + 2 * s]! | flags[start + 3 * s]!)) {
          if (!bits.bit(17)) continue;
          row = 2 * bits.bit(18) + bits.bit(18);
          this.significant(bits, start + s * row, row === 0);
          row++;
        }
        for (let i = start + s * row; row < rows; row++, i += s) {
          const state = flags[i]!;
          if (kind === 2) {
            if (!(state & SIGNIFICANT) || (state & VISITED)) continue;
            const context = state & REFINED ? 16 : state & 127 ? 15 : 14;
            const weight = state & ROI ? this.foreground : this.weight;
            this.values[i]! += (bits.bit(context) - 0.5) * weight;
            flags[i] = state | REFINED;
          } else if (kind === 1) {
            if (!state || (state & SIGNIFICANT)) continue;
            if (bits.bit(this.labels[state]!)) this.significant(bits, i, row === 0);
            flags[i]! |= VISITED;
          } else if (state & VISITED) flags[i] = state & ~VISITED;
          else if (!(state & SIGNIFICANT) && bits.bit(this.labels[state]!)) {
            this.significant(bits, i, row === 0);
          }
        }
      }
    }
  }

  sample(index: number, reversible: boolean, delta: number): number {
    const value = this.values[index]!;
    return this.signs[index]! * (reversible ? Math.floor(value) : value * delta);
  }
}

function decodeBlock(block: Block, band: Band, res: Resolution): BitPlanes {
  const style = res.coding.style;
  const contexts = new Uint8Array(19);
  reset(contexts);
  const planes = new BitPlanes(block, band, res);
  let pass = 0;
  for (const segment of block.segments) {
    if (!segment.chunks.length) break;
    const raw = !!(style & BYPASS) && pass >= 10 && pass % 3 !== 0;
    const bits = new Decisions(join(segment.chunks), contexts, raw);
    for (let i = 0; i < segment.passes; i++, pass++) {
      const plane = band.planes - block.zero - 1 - Math.ceil(pass / 3);
      if (plane < 0) fail('too many bit planes');
      planes.pass(bits, pass, plane);
      if ((style & SEGMENT_SYMBOL) && pass % 3 === 0) {
        const symbol = bits.bit(18) * 8 + bits.bit(18) * 4 + bits.bit(18) * 2 + bits.bit(18);
        if (symbol !== 10 && !segment.partial) fail('invalid segmentation symbol');
      }
      if (segment.partial && bits.padding) return planes;
      if (style & RESET) reset(contexts);
    }
  }
  return planes;
}

type Samples = Int32Array | Float32Array;

// T.800 F.3. Symmetric extension reflects the second sample onto the missing neighbour.
function lift(line: Samples, length: number, parity: number, factor: number): void {
  for (let i = parity; i < length; i += 2) {
    const sum = line[i ? i - 1 : 1]! + line[i + 1 < length ? i + 1 : length - 2]!;
    line[i]! += factor * sum;
  }
}

function inverseLine(line: Samples, length: number, odd: number, reversible: boolean): void {
  if (length === 1) {
    if (odd) line[0]! /= 2;
    return;
  }
  if (reversible) {
    for (let i = odd; i < length; i += 2) {
      const sum = line[i ? i - 1 : 1]! + line[i + 1 < length ? i + 1 : length - 2]!;
      line[i]! -= Math.floor((sum + 2) / 4);
    }
    for (let i = 1 - odd; i < length; i += 2) {
      const sum = line[i ? i - 1 : 1]! + line[i + 1 < length ? i + 1 : length - 2]!;
      line[i]! += Math.floor(sum / 2);
    }
  } else {
    const k = 1.230174104914001;
    for (let i = 0; i < length; i++) line[i]! *= (i & 1) === odd ? k : 1 / k;
    lift(line, length, odd, -0.443506852043971);
    lift(line, length, 1 - odd, -0.882911075530934);
    lift(line, length, odd, 0.052980118572961);
    lift(line, length, 1 - odd, 1.586134342059924);
  }
}

function synthesize(data: Samples, res: Resolution): void {
  const width = res.x1 - res.x0, height = res.y1 - res.y0;
  const reversible = res.coding.reversible;
  const size = Math.max(width, height);
  const line = reversible ? new Int32Array(size) : new Float32Array(size);
  for (let y = 0; y < height; y++) {
    const row = data.subarray(y * width, (y + 1) * width);
    inverseLine(row, width, res.x0 & 1, reversible);
  }
  for (let x = 0; x < width; x++) {
    for (let i = x, y = 0; y < height; y++, i += width) line[y] = data[i]!;
    inverseLine(line, height, res.y0 & 1, reversible);
    for (let i = x, y = 0; y < height; y++, i += width) data[i] = line[y]!;
  }
}

function reconstruct(levels: Resolution[]): Samples {
  let low: Samples | undefined;
  for (const res of levels) {
    const w = res.x1 - res.x0, h = res.y1 - res.y0;
    const reversible = res.coding.reversible;
    const data = reversible ? new Int32Array(w * h) : new Float32Array(w * h);
    if (low) {
      let index = 0;
      for (let y = res.y0 & 1; y < h; y += 2) {
        for (let x = res.x0 & 1; x < w; x += 2) data[y * w + x] = low[index++]!;
      }
    }
    const step = res.level ? 2 : 1;
    for (const band of res.bands) {
      for (const group of band.groups.values()) {
        for (const block of group.blocks) {
          if (!block.passes) continue;
          const values = decodeBlock(block, band, res);
          const x0 = block.x0 * step + (band.orientation & 1) - res.x0;
          const y0 = block.y0 * step + (band.orientation >> 1) - res.y0;
          for (let y = 0; y < block.y1 - block.y0; y++) {
            let target = (y0 + y * step) * w + x0;
            let index = (y + 1) * values.stride + 1;
            for (let x = block.x0; x < block.x1; x++, target += step) {
              data[target] = values.sample(index++, reversible, band.delta);
            }
          }
        }
      }
      band.groups.clear();
    }
    if (res.level && w && h) synthesize(data, res);
    low = data;
  }
  return low!;
}

// T.800 G.2 and G.3, inverse multiple-component transformations.
function transform(y: Samples, cb: Samples, cr: Samples, reversible: boolean): void {
  for (let i = 0; i < y.length; i++) {
    const l = y[i]!, u = cb[i]!, v = cr[i]!;
    if (reversible) {
      const green = l - Math.floor((u + v) / 4);
      y[i] = green + v;
      cb[i] = green;
      cr[i] = green + u;
    } else {
      y[i] = l + 1.402 * v;
      cb[i] = l - 0.344136 * u - 0.714136 * v;
      cr[i] = l + 1.772 * u;
    }
  }
}

function byte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function convertYcc(picture: JpxPicture): void {
  if (picture.components < 3) fail('missing YCC channels');
  const data = picture.data;
  for (let i = 0; i < data.length; i += picture.components) {
    const l = data[i]!, u = data[i + 1]! - 128, v = data[i + 2]! - 128;
    data[i] = byte(l + 1.402 * v);
    data[i + 1] = byte(l - 0.344136 * u - 0.714136 * v);
    data[i + 2] = byte(l + 1.772 * u);
  }
  picture.colour = 'rgb';
}

interface Channel {
  index: number;
  column?: PaletteColumn;
}

function channelOrder(components: number, defs?: Reader): { order: number[]; alpha?: number } {
  const order = Array.from({ length: components }, (_, i) => i);
  const positions = order.slice();
  let opacity: number | undefined;
  if (defs) {
    const count = defs.word();
    for (let i = 0; i < count; i++) {
      const channel = defs.word(), type = defs.word(), association = defs.word();
      if (channel >= components) fail('invalid channel definition');
      if (type === 1 || type === 2) {
        if (opacity !== undefined && opacity !== channel) unsupported('multiple opacity channels');
        opacity = channel;
      } else if (type === 0 && association > 0 && association <= components) {
        const slot = association - 1;
        const current = positions[channel]!;
        positions[channel] = slot;
        positions[order[slot]!] = current;
        order[current] = order[slot]!;
        order[slot] = channel;
      } else if (type !== 0 && type !== 65535) unsupported('channel type');
    }
  }
  return { order, alpha: opacity === undefined ? undefined : positions[opacity] };
}

function output(grid: Grid, meta: Metadata): { picture: JpxPicture; channels: Channel[][] } {
  const mapping = channelMapping(grid, meta);
  const width = grid.x1 - grid.x0, height = grid.y1 - grid.y0, components = mapping.length;
  checkSize(width, height, components);
  const channels: Channel[][] = grid.components.map(() => []);
  const { order, alpha } = channelOrder(components, meta.definitions);
  for (const [index, n] of order.entries()) {
    const { source, column } = mapping[n]!;
    if (!channels[source]) fail('missing mapped component');
    channels[source]!.push({ index, column });
  }
  const first = mapping[order[0]!]!;
  const bitsPerComponent = (first.column ?? grid.components[first.source]!).bits;
  const picture: JpxPicture = { width, height, components, bitsPerComponent, data: new Uint8Array(width * height * components) };
  if (meta.colour) picture.colour = meta.colour;
  if (alpha !== undefined) picture.alpha = alpha;
  return { picture, channels };
}

function writeSamples(picture: JpxPicture, grid: Grid, res: Resolution, samples: Samples, channels: Channel[]): void {
  const component = grid.components[res.component]!;
  const { dx, dy, bits } = component;
  const bias = 2 ** (bits - 1);
  const { width, data, components } = picture;
  for (const { index, column } of channels) {
    const scale = 255 / (2 ** (column?.bits ?? bits) - 1);
    let pos = 0;
    for (let y = res.y0; y < res.y1; y++) {
      const top = y === Math.ceil(grid.y0 / dy) ? 0 : y * dy - grid.y0;
      const bottom = Math.min(grid.y1, (y + 1) * dy) - grid.y0;
      for (let x = res.x0; x < res.x1; x++) {
        let value = Math.round(samples[pos++]!) + bias;
        if (column) {
          if (component.signed) value -= bias;
          value = column.values[Math.max(0, Math.min(column.values.length - 1, value))]!;
        }
        const scaledValue = byte(value * scale);
        const left = x === Math.ceil(grid.x0 / dx) ? 0 : x * dx - grid.x0;
        const right = Math.min(grid.x1, (x + 1) * dx) - grid.x0;
        for (let row = top; row < bottom; row++) {
          let offset = (row * width + left) * components + index;
          for (let col = left; col < right; col++, offset += components) data[offset] = scaledValue;
        }
      }
    }
  }
}

function decodeTile(grid: Grid, number: number, main: Settings, tile: Tile, picture: JpxPicture,
                    channels: Channel[][], budget: Budget, lost: () => void): void {
  const x = grid.tx + (number % grid.across) * grid.tw;
  const y = grid.ty + Math.floor(number / grid.across) * grid.th;
  const area = {
    x0: Math.max(x, grid.x0), y0: Math.max(y, grid.y0),
    x1: Math.min(x + grid.tw, grid.x1), y1: Math.min(y + grid.th, grid.y1),
  };
  const order = tile.settings.order ?? main.order ?? fail('missing COD');
  budget.beginTile();
  const levels = buildResolutions(grid, area, main, tile.settings, budget);
  unpack(tile, main, area, levels, order, budget, lost);
  const write = (i: number, samples: Samples) => {
    const component = levels[i]!;
    writeSamples(picture, grid, component[component.length - 1]!, samples, channels[i]!);
  };
  if (order.mct) {
    const first = grid.components[0]!;
    const reversible = levels[0]![0]!.coding.reversible;
    for (let i = 1; i <= 2; i++) {
      const component = grid.components[i];
      if (!component || component.dx !== first.dx || component.dy !== first.dy ||
          levels[i]![0]!.coding.reversible !== reversible) fail('incompatible transformed components');
    }
    const red = reconstruct(levels[0]!), green = reconstruct(levels[1]!), blue = reconstruct(levels[2]!);
    transform(red, green, blue, reversible);
    write(0, red);
    write(1, green);
    write(2, blue);
  }
  for (let i = order.mct ? 3 : 0; i < levels.length; i++) write(i, reconstruct(levels[i]!));
}

/** `lost` is called when the data ends before the picture does. */
export function decodeJpx(data: Uint8Array, lost: () => void = () => {}): JpxPicture {
  const meta: Metadata = {};
  const input = new Reader(data);
  const stream = data[0] === 255 ? input : boxes(input, meta);
  if (!stream || !stream.marker(0x4f) || marker(stream) !== 0x51) fail('missing JPEG 2000 codestream');
  const grid = readGrid(segment(stream), meta);
  const main = new Settings();
  const tiles = readTiles(stream, grid, main, lost);
  if (!tiles.size) fail('missing tile data');
  const { picture, channels } = output(grid, meta);
  const budget = new Budget();
  for (const [number, tile] of tiles) decodeTile(grid, number, main, tile, picture, channels, budget, lost);
  if (picture.colour === 'ycc') convertYcc(picture);
  return picture;
}
