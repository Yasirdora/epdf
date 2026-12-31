/**
 * An open PDF: finds every object through the cross-reference data (tables,
 * streams, hybrids and their updates, ISO 32000-2, 7.5), and by searching the
 * whole file when that data is missing or wrong.
 */
import { openCrypt, type Decryptor } from './crypt.js';
import { unfilter, type Unfiltered } from './filters.js';
import { Dict, Name, PdfString, Ref, Stream, isName, type PdfValue, type Resolver } from './objects.js';
import { END, Parser, Word, isSpace } from './parser.js';

/** Where an object stands: at a byte of the file, or inside an object stream. */
type Place = { at: number; gen: number } | { within: number; index: number };

export interface OpenOptions {
  password?: string;
}

export interface Page {
  /** The page's own object; undefined in the rare file that writes a page directly into the tree. */
  ref: Ref | undefined;
  dict: Dict;
  resources: Dict | undefined;
  /** left, bottom, right, top in the page's own units: the crop box within the media box */
  box: [number, number, number, number];
  rotate: 0 | 90 | 180 | 270;
  /** the size of one unit in points */
  unit: number;
}

export class NotPdf extends Error {}

export class PdfFile implements Resolver {
  trailer: Dict = new Dict(this);
  /** True when the cross-reference data was unusable and the file was searched instead. */
  repaired = false;
  /** Where the newest cross-reference section begins, for an update to point back to; -1 in a repaired file. */
  lastXref = -1;
  /** True when that section is a stream; an update then has to be one, too. */
  xrefIsStream = false;
  /** The file's first byte that counts: some files have a mail header or other bytes in front. */
  readonly shift: number;

  private readonly places = new Map<number, Place | null>();
  private readonly objects = new Map<number, PdfValue>();
  private readonly packs = new Map<number, Map<number, PdfValue>>();
  private readonly opening = new Set<number>();
  private readonly origins = new WeakMap<Stream, Ref>();
  private decryptor: Decryptor | undefined;
  private pageList: Page[] | undefined;
  private scanned: Map<number, { at: number; gen: number }> | undefined;

  constructor(readonly bytes: Uint8Array, options: OpenOptions = {}) {
    const header = find(bytes, '%PDF-', 0, Math.min(bytes.length, 4096));
    this.shift = Math.max(0, header);
    if (header < 0 && find(bytes, ' obj', 0) < 0) throw new NotPdf('This is not a PDF.');
    try {
      this.readXref();
      if (!this.root) throw new Error('file: the catalog is missing');
      this.unlock(options);
      if (!this.pages.length) throw new Error('file: no pages were found');
    } catch (error) {
      if (error instanceof Error && error.name === 'PasswordNeeded') throw error;
      this.search(options);
      this.unlock(options);
    }
  }

  get encrypted(): boolean {
    return this.decryptor !== undefined;
  }
  /** Permissions of an encrypted file, or undefined. */
  get permissions(): number | undefined {
    return this.decryptor?.permissions;
  }
  get root(): Dict | undefined {
    return this.trailer.dict('Root');
  }
  /** One more than the highest object number in use. */
  get size(): number {
    let highest = 0;
    for (const num of this.places.keys()) if (num > highest) highest = num;
    return Math.max(highest + 1, this.trailer.number('Size') ?? 0);
  }

  resolve(value: PdfValue | undefined): PdfValue {
    for (let i = 0; value instanceof Ref; i++) {
      if (i > 32) return null;
      value = this.object(value.num);
    }
    return value ?? null;
  }

  object(num: number): PdfValue {
    const known = this.objects.get(num);
    if (known !== undefined) return known;
    const place = this.places.get(num);
    if (!place || this.opening.has(num)) return null;
    this.opening.add(num);
    try {
      const value = 'at' in place ? this.readFrom(place.at, num) : this.readWithin(place.within, num);
      this.objects.set(num, value);
      return value;
    } finally {
      this.opening.delete(num);
    }
  }

  /** The stream's data; a picture format may be left to decode. */
  unfilter(stream: Stream): Unfiltered {
    const origin = this.origins.get(stream);
    if (!origin || !this.decryptor) return unfilter(stream);
    const raw = this.decryptor.stream(stream.raw, origin.num, origin.gen, cryptFilter(stream.dict));
    return unfilter(new Stream(stream.dict, raw));
  }
  /** The stream's data, for everything that isn't a picture. */
  readonly data = (stream: Stream): Uint8Array => this.unfilter(stream).bytes;

  /** The number of the object a stream is; -1 for a stream made up by the reader. */
  numberOf(stream: Stream): number {
    return this.origins.get(stream)?.num ?? -1;
  }

  /** Everything a repaired file needs to be indexed anew: object numbers and where they stand. */
  *index(): Iterable<[number, Place]> {
    for (const [num, place] of this.places) if (place) yield [num, place];
  }

  // ---- cross-reference data

  private readXref(): void {
    const { bytes } = this;
    const mark = findLast(bytes, 'startxref', bytes.length);
    if (mark < 0) throw new Error('file: startxref is missing');
    const start = new Parser(bytes, mark + 9).value();
    if (typeof start !== 'number') throw new Error('file: startxref has no number');
    this.lastXref = start;
    const seen = new Set<number>();
    const queue = [start];
    for (let first = true; queue.length; first = false) {
      const at = queue.shift()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const { trailer, stream } = this.readSection(at + this.shift, seen);
      if (first) {
        this.trailer = trailer;
        this.xrefIsStream = stream;
      } else for (const [key, value] of trailer.entries) if (!this.trailer.entries.has(key)) this.trailer.entries.set(key, value);
      const before = trailer.raw('Prev');
      if (typeof before === 'number') queue.push(before);
    }
    this.places.set(0, null);
  }

  private readSection(at: number, seen: Set<number>): { trailer: Dict; stream: boolean } {
    const parser = new Parser(this.bytes, at, this);
    parser.skipSpace();
    const from = parser.at;
    const first = parser.next();
    if (first instanceof Word && first.word.startsWith('xref')) {
      parser.at = from + 4;
      // In a hybrid section the stream overrides the table, including
      // free entries used as placeholders for compressed objects.
      const entries = new Map<number, Place | null>();
      const trailer = this.readTable(parser, entries);
      const hybrid = trailer.raw('XRefStm');
      if (typeof hybrid === 'number' && !seen.has(hybrid)) {
        seen.add(hybrid);
        this.readXrefStream(hybrid + this.shift);
      }
      for (const [num, place] of entries) this.place(num, place);
      return { trailer, stream: false };
    }
    if (typeof first === 'number' || first instanceof Ref) return { trailer: this.readXrefStream(from), stream: true };
    throw new Error('file: no cross-reference section where one should be');
  }

  private readTable(parser: Parser, entries: Map<number, Place | null>): Dict {
    for (;;) {
      const first = parser.next();
      if (first instanceof Word && first.word === 'trailer') break;
      const count = parser.next();
      if (typeof first !== 'number' || typeof count !== 'number') throw new Error('file: the cross-reference table is damaged');
      let start = first;
      for (let i = 0; i < count; i++) {
        const back = parser.at;
        const at = parser.next();
        const gen = parser.next();
        const kind = parser.next();
        if (typeof at !== 'number' || typeof gen !== 'number' || !(kind instanceof Word)) {
          // A count that is too high: the trailer has already begun.
          parser.at = back;
          break;
        }
        // Some writers count from 1 although their first entry is that of object 0.
        if (i === 0 && start === 1 && kind.word === 'f' && gen === 65535) start = 0;
        entries.set(start + i, kind.word === 'n' ? { at: at + this.shift, gen } : null);
      }
    }
    const trailer = parser.next();
    if (!(trailer instanceof Dict)) throw new Error('file: the trailer is damaged');
    return trailer;
  }

  private readXrefStream(at: number): Dict {
    const stream = this.readAt(at);
    if (!(stream instanceof Stream)) throw new Error('file: the cross-reference stream is damaged');
    const { dict } = stream;
    const widths = dict.numbers('W');
    if (!widths || widths.length < 3) throw new Error('file: the cross-reference stream has no widths');
    const data = unfilter(stream).bytes;
    const ranges = dict.numbers('Index') ?? [0, dict.number('Size') ?? 0];
    let from = 0;
    const field = (width: number, missing: number): number => {
      if (!width) return missing;
      let value = 0;
      for (let i = 0; i < width; i++) value = value * 256 + (data[from++] ?? 0);
      return value;
    };
    const row = widths[0]! + widths[1]! + widths[2]!;
    if (!row || widths.some((width) => !Number.isSafeInteger(width) || width < 0)) throw new Error('file: invalid cross-reference widths');
    for (let i = 0; i + 1 < ranges.length; i += 2) {
      for (let k = 0; k < ranges[i + 1]! && from + row <= data.length; k++) {
        const type = field(widths[0]!, 1);
        const second = field(widths[1]!, 0);
        const third = field(widths[2]!, 0);
        const num = ranges[i]! + k;
        // Packed, a few bytes can list objects without end; a file can't hold more objects than it has bytes.
        if (this.places.size > this.bytes.length) throw new Error('file: the cross-reference stream lists more objects than the file can hold');
        if (type === 0) this.place(num, null);
        else if (type === 1) this.place(num, { at: second + this.shift, gen: third });
        else if (type === 2) this.place(num, { within: second, index: third });
      }
    }
    return dict;
  }

  /** Newer sections are read first, so what is known already wins. */
  private place(num: number, place: Place | null): void {
    if (!this.places.has(num)) this.places.set(num, place);
  }

  // ---- objects

  /** One wrong entry in an otherwise good table: the object is searched for, and null when it is nowhere. */
  private readFrom(at: number, num: number): PdfValue {
    try {
      return this.readAt(at, num);
    } catch {
      const other = this.scan().get(num);
      return other && other.at !== at ? this.readAt(other.at, num) : null;
    }
  }

  /** Every "12 0 obj" in the file; the last one of a number counts. */
  private scan(): Map<number, { at: number; gen: number }> {
    if (!this.scanned) {
      this.scanned = new Map();
      for (let at = find(this.bytes, 'obj', 0); at >= 0; at = find(this.bytes, 'obj', at + 3)) {
        const head = objectHead(this.bytes, at);
        if (head) this.scanned.set(head.num, { at: head.at, gen: head.gen });
      }
    }
    return this.scanned;
  }

  private readAt(at: number, expected?: number): PdfValue {
    const parser = new Parser(this.bytes, at, this);
    const num = parser.next();
    const gen = parser.next();
    const word = parser.next();
    if (typeof num !== 'number' || typeof gen !== 'number' || !(word instanceof Word) || !word.word.startsWith('obj') || (expected !== undefined && num !== expected)) {
      throw new Error(`file: object ${expected ?? ''} is not where it should be`);
    }
    if (word.word.length > 3) parser.at -= word.word.length - 3;
    const value = parser.next();
    if (value === END || value instanceof Word) return null;
    if (value instanceof Dict) {
      parser.skipSpace();
      if (startsWith(this.bytes, 'stream', parser.at)) return this.readStream(value, parser.at + 6, new Ref(num, gen));
    }
    return this.decryptor && expected !== undefined ? this.decryptStrings(value, num, gen, 0) : value;
  }

  private readStream(dict: Dict, at: number, origin: Ref): Stream {
    const { bytes } = this;
    while (bytes[at] === 32) at++;
    if (bytes[at] === 13) at++;
    if (bytes[at] === 10) at++;
    const length = dict.number('Length');
    let end = length !== undefined && length >= 0 ? at + length : -1;
    if (end < 0 || end > bytes.length || !this.endsHere(end)) {
      end = find(bytes, 'endstream', at);
      if (end < 0) end = find(bytes, 'endobj', at);
      if (end < 0) end = bytes.length;
      if (bytes[end - 1] === 10) end--;
      if (bytes[end - 1] === 13) end--;
      end = Math.max(at, end);
    }
    if (this.decryptor) this.decryptStrings(dict, origin.num, origin.gen, 0);
    const stream = new Stream(dict, bytes.subarray(at, end));
    if (!isName(dict.raw('Type'), 'XRef')) this.origins.set(stream, origin);
    return stream;
  }

  private endsHere(at: number): boolean {
    while (isSpace(this.bytes[at])) at++;
    return startsWith(this.bytes, 'endstream', at) || startsWith(this.bytes, 'endobj', at);
  }

  private decryptStrings(value: PdfValue, num: number, gen: number, depth: number): PdfValue {
    if (value instanceof PdfString) return new PdfString(this.decryptor!.string(value.bytes, num, gen));
    if (depth > 100) return value;
    if (Array.isArray(value)) for (let i = 0; i < value.length; i++) value[i] = this.decryptStrings(value[i]!, num, gen, depth + 1);
    else if (value instanceof Dict) for (const [key, item] of value.entries) value.entries.set(key, this.decryptStrings(item, num, gen, depth + 1));
    return value;
  }

  private readWithin(within: number, num: number): PdfValue {
    let pack = this.packs.get(within);
    if (!pack) {
      const stream = this.object(within);
      pack = stream instanceof Stream ? this.unpack(stream) : new Map<number, PdfValue>();
      this.packs.set(within, pack);
    }
    return pack.get(num) ?? null;
  }

  private unpack(stream: Stream): Map<number, PdfValue> {
    const found = new Map<number, PdfValue>();
    const data = this.data(stream);
    const first = stream.dict.number('First') ?? 0;
    const heads = new Parser(data, 0);
    const count = Math.min(stream.dict.number('N') ?? 0, data.length);
    for (let i = 0; i < count; i++) {
      const num = heads.next();
      const at = heads.next();
      if (typeof num !== 'number' || typeof at !== 'number') break;
      if (!found.has(num)) found.set(num, new Parser(data, first + at, this).value());
    }
    return found;
  }

  private unlock({ password }: OpenOptions): void {
    const encrypt = this.trailer.dict('Encrypt');
    if (!encrypt) return;
    const id = this.trailer.array('ID')?.[0];
    const decryptor = openCrypt(encrypt, id instanceof PdfString ? id.bytes : new Uint8Array(0), password);
    // The encryption dictionary itself is never encrypted; everything read before now was read without the key.
    const own = this.trailer.raw('Encrypt');
    this.objects.clear();
    this.packs.clear();
    this.pageList = undefined;
    if (own instanceof Ref) this.objects.set(own.num, encrypt);
    this.decryptor = decryptor;
  }

  // ---- a file whose cross-reference data can't be used

  private search(options: OpenOptions): void {
    const { bytes } = this;
    this.repaired = true;
    this.lastXref = -1;
    this.decryptor = undefined;
    this.places.clear();
    this.objects.clear();
    this.packs.clear();
    this.pageList = undefined;
    for (const [num, place] of this.scan()) this.places.set(num, place);
    if (!this.places.size) throw new NotPdf('This is not a PDF.');
    this.trailer = this.findTrailer();
    const packs: number[] = [];
    for (const [num, place] of [...this.places]) {
      if (!place || !('at' in place)) continue;
      const dict = this.peek(place.at);
      if (dict && isName(dict.raw('Type'), 'ObjStm')) packs.push(num);
    }
    if (this.trailer.has('Encrypt') && packs.length) this.unlock(options);
    for (const within of packs) {
      const stream = this.object(within);
      if (!(stream instanceof Stream)) continue;
      const pack = this.unpack(stream);
      this.packs.set(within, pack);
      let index = 0;
      for (const num of pack.keys()) {
        if (!this.places.has(num)) this.places.set(num, { within, index });
        index++;
      }
    }
    if (!this.root) {
      for (const [num] of this.places) {
        const value = this.quietly(num);
        if (value instanceof Dict && isName(value.raw('Type'), 'Catalog')) this.trailer.entries.set('Root', new Ref(num, 0));
      }
    }
    if (!this.root) throw new Error('file: this PDF is too damaged to open');
  }

  private findTrailer(): Dict {
    const { bytes } = this;
    const joined = new Dict(this);
    const take = (dict: Dict): void => {
      for (const key of ['Root', 'Info', 'ID', 'Encrypt', 'Size']) {
        const value = dict.raw(key);
        if (value !== undefined && !joined.has(key)) joined.entries.set(key, value);
      }
    };
    for (let at = findLast(bytes, 'trailer', bytes.length); at >= 0; at = findLast(bytes, 'trailer', at)) {
      const found = new Parser(bytes, at + 7, this).next();
      if (found instanceof Dict) take(found);
      if (joined.has('Root') || at === 0) break;
    }
    if (!joined.has('Root')) {
      for (const [, place] of [...this.places].reverse()) {
        const dict = place && 'at' in place ? this.peek(place.at) : undefined;
        if (dict && isName(dict.raw('Type'), 'XRef')) take(dict);
        if (joined.has('Root')) break;
      }
    }
    return joined;
  }

  /** The dictionary at the beginning of an object, without its stream. */
  private peek(at: number): Dict | undefined {
    const parser = new Parser(this.bytes, at, this);
    parser.next();
    parser.next();
    const word = parser.next();
    if (word instanceof Word && word.word.length > 3) parser.at -= word.word.length - 3;
    try {
      const value = parser.next();
      return value instanceof Dict ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private quietly(num: number): PdfValue {
    try {
      return this.object(num);
    } catch {
      return null;
    }
  }

  // ---- pages

  get pages(): readonly Page[] {
    return (this.pageList ??= this.findPages());
  }

  private findPages(): Page[] {
    const found: Page[] = [];
    // A node of the tree is walked once, so a tree that leads back into itself ends. A page may stand in it
    // more than once, and then it is shown as often: every reader counts it that way.
    const walked = new Set<Dict>();
    const walk = (node: PdfValue | undefined, inherited: Dict, depth: number): void => {
      const dict = this.resolve(node);
      if (!(dict instanceof Dict) || depth > 100 || found.length > 100000) return;
      const kids = dict.get('Kids');
      const isNode = Array.isArray(kids) && !isName(dict.get('Type'), 'Page');
      if (isNode && walked.has(dict)) return;
      if (isNode) walked.add(dict);
      const own = new Dict(this);
      for (const key of INHERITED) {
        const value = dict.raw(key) ?? inherited.raw(key);
        if (value !== undefined) own.entries.set(key, value);
      }
      if (isNode) for (const kid of kids) walk(kid, own, depth + 1);
      else found.push(makePage(node instanceof Ref ? node : undefined, dict, own));
    };
    walk(this.root?.raw('Pages'), new Dict(this), 0);
    if (!found.length && this.repaired) {
      for (const [num] of this.places) {
        const value = this.quietly(num);
        if (value instanceof Dict && isName(value.raw('Type'), 'Page')) found.push(makePage(new Ref(num, 0), value, value));
      }
    }
    return found;
  }
}

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

function makePage(ref: Ref | undefined, dict: Dict, inherited: Dict): Page {
  const media = rectangle(inherited.numbers('MediaBox')) ?? [0, 0, 612, 792];
  const crop = rectangle(inherited.numbers('CropBox')) ?? media;
  const both: Page['box'] = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])];
  const turn = (((Math.round((inherited.number('Rotate') ?? 0) / 90) * 90) % 360) + 360) % 360;
  const unit = dict.number('UserUnit') ?? 1;
  return {
    ref,
    dict,
    resources: inherited.dict('Resources'),
    box: both[2] - both[0] > 0 && both[3] - both[1] > 0 ? both : media,
    rotate: turn as Page['rotate'],
    unit: unit > 0 && unit < 1000 ? unit : 1,
  };
}

/** A rectangle with its corners in order; undefined when it has no area. */
export function rectangle(numbers: number[] | undefined): Page['box'] | undefined {
  if (!numbers || numbers.length < 4) return undefined;
  const [a, b, c, d] = numbers as [number, number, number, number];
  const box: Page['box'] = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
  return box[2] > box[0] && box[3] > box[1] ? box : undefined;
}

function cryptFilter(dict: Dict): string | undefined {
  const filter = dict.get('Filter');
  const list = Array.isArray(filter) ? filter : [filter];
  if (!(list[0] instanceof Name) || list[0].name !== 'Crypt') return undefined;
  const parms = dict.get('DecodeParms');
  const own = Array.isArray(parms) ? dict.array('DecodeParms')![0] : parms;
  return own instanceof Dict ? (own.name('Name') ?? 'Identity') : 'Identity';
}

// ---- searching bytes

export function startsWith(bytes: Uint8Array, text: string, at: number): boolean {
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

export function find(bytes: Uint8Array, text: string, from: number, to = bytes.length): number {
  const first = text.charCodeAt(0);
  for (let at = bytes.indexOf(first, from); at >= 0 && at < to; at = bytes.indexOf(first, at + 1)) if (startsWith(bytes, text, at)) return at;
  return -1;
}

export function findLast(bytes: Uint8Array, text: string, before: number): number {
  const first = text.charCodeAt(0);
  if (before <= 0) return -1;
  for (let at = bytes.lastIndexOf(first, before - 1); at >= 0; at = at ? bytes.lastIndexOf(first, at - 1) : -1) if (startsWith(bytes, text, at)) return at;
  return -1;
}

/** Reads "12 0 " backwards from the word obj. */
function objectHead(bytes: Uint8Array, at: number): { num: number; gen: number; at: number } | undefined {
  const digit = (i: number): boolean => bytes[i]! >= 48 && bytes[i]! <= 57;
  let i = at - 1;
  while (isSpace(bytes[i])) i--;
  if (!digit(i)) return undefined;
  const genEnd = i + 1;
  // No more digits than a generation has: a row of a million would be more than a call can take.
  while (digit(i) && genEnd - i < 7) i--;
  const gen = i + 1;
  if (!isSpace(bytes[i])) return undefined;
  while (isSpace(bytes[i])) i--;
  if (!digit(i)) return undefined;
  const numEnd = i + 1;
  while (digit(i) && numEnd - i < 11) i--;
  const read = (from: number, to: number): number => Number(String.fromCharCode(...bytes.subarray(from, to)));
  return { num: read(i + 1, numEnd), gen: read(gen, genEnd), at: i + 1 };
}
