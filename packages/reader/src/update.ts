/**
 * Adds to a PDF without changing one byte of it (ISO 32000-2, 7.5.6): new and
 * replaced objects go behind the end of the file, followed by a cross-reference
 * section that points back to the old one. What was sent stays in the file
 * exactly as it was, and whoever has the original can prove it.
 */
import { deflate } from '@epdf/core';
import { md5 } from './crypt/md5.js';
import { contentRefs, joinContent, looseEnds, type Loose } from './content.js';
import { LARGEST } from './filters.js';
import { PdfFile, type Page } from './file.js';
import type { Matrix } from './matrix.js';
import { Dict, Name, PdfString, Ref, Stream, dictOf, latin1Bytes, type PdfValue } from './objects.js';

/** One more than the highest object number a reader has to accept (ISO 32000-2, Annex C). */
const MOST_OBJECTS = 8388608;
/** Readers keep a few dozen nested graphics states; a page far beyond that is not one to add to. */
const DEEPEST_STATES = 10000;
const SPACE = 32;
const EMPTY = new Uint8Array(0);

interface PageChange {
  page: Page;
  /** the page's dictionary as it will be written */
  dict: Dict;
  /** operators that draw the added forms, after the page's own content */
  drawn: string[];
  annotations: Ref[];
  content?: PageContent;
}

interface PageContent {
  /** the entries of /Contents, and the data of each */
  refs: PdfValue[];
  parts: Uint8Array[];
  loose: Loose;
}

export class Update {
  private readonly changed = new Map<number, { gen: number; body: Uint8Array }>();
  /** by object number: a page that stands twice in the tree is one object, changed once */
  private readonly pages = new Map<number, PageChange>();
  private next: number;

  constructor(private readonly file: PdfFile) {
    if (file.encrypted) throw new Error('update: adding to an encrypted PDF is not supported');
    // New objects are numbered after the last one. Numbers beyond what readers accept (Annex C) would collide or be dropped.
    if (!(file.size < MOST_OBJECTS)) throw new Error('update: the object numbers of this PDF are too large to add to it');
    this.next = file.size;
  }

  add(value: PdfValue): Ref {
    const ref = new Ref(this.next++, 0);
    this.replace(ref, value);
    return ref;
  }

  replace(ref: Ref, value: PdfValue): void {
    this.changed.set(ref.num, { gen: ref.gen, body: serialize(value) });
  }

  /** A new stream, packed. */
  stream(entries: Record<string, PdfValue>, data: Uint8Array): Ref {
    const dict = dictOf(entries);
    const packed = deflate(data);
    dict.entries.set('Filter', Name.of('FlateDecode'));
    dict.entries.set('Length', packed.length);
    return this.add(new Stream(dict, packed));
  }

  /**
   * Draws a form on top of a page's content. That content is wrapped in q and Q,
   * so nothing it leaves behind (a moved origin, a clip) reaches the form.
   */
  draw(page: Page, form: Ref, matrix: Matrix): void {
    const change = this.change(page);
    // Read now: a page that can't be added to says so here, before anything is written.
    this.contentOf(page);
    // Resources that come from the page tree are copied into the page: the tree itself stays as it is.
    const resources = copy(this.file.resolve(change.dict.raw('Resources') ?? null) ?? page.resources ?? null);
    const forms = copy(this.file.resolve(resources.raw('XObject')));
    let name = `ePDF${forms.entries.size + 1}`;
    while (forms.has(name)) name += '_';
    forms.entries.set(name, form);
    resources.entries.set('XObject', forms);
    change.dict.entries.set('Resources', resources);
    change.drawn.push(`q ${matrix.map(precise).join(' ')} cm /${name} Do Q`);
  }

  /** Adds an annotation to a page, above those it has. The page's content stays as it is. */
  annotate(page: Page, annotation: Dict): Ref {
    const change = this.change(page);
    const own = copy(annotation);
    own.entries.set('P', page.ref!);
    const ref = this.add(own);
    change.annotations.push(ref);
    return ref;
  }

  private change(page: Page): PageChange {
    if (!page.ref) throw new Error('update: this page is not an object of its own; adding to it is not supported');
    // The page is written anew from what was read, and that holds one of the two.
    if (page.dict.repeated) throw new Error('update: the page names an entry twice with different values; readers disagree which one counts');
    let change = this.pages.get(page.ref.num);
    if (!change) {
      this.pages.set(page.ref.num, (change = { page, dict: copy(page.dict), drawn: [], annotations: [] }));
    }
    return change;
  }

  /** The whole file: the original, then everything that is new. */
  bytes(): Uint8Array {
    for (const { page, dict, drawn, annotations } of this.pages.values()) {
      if (drawn.length) dict.entries.set('Contents', this.wrapped(page, drawn));
      if (annotations.length) {
        // A list of its own for this page: the old one may be an object that other pages share.
        const before = page.dict.get('Annots');
        dict.entries.set('Annots', [...(Array.isArray(before) ? before : []), ...annotations]);
      }
      this.replace(page.ref!, dict);
    }
    this.pages.clear();
    const result = this.file.repaired ? this.whole() : this.appended();
    this.check(result);
    return result;
  }

  /**
   * Reads the result as a reader will, before anyone else gets it. It has to open
   * without a search and with the pages it had. Where the original had to be
   * searched itself, every object of it has to read as before: such a file can
   * end in the middle of an object, which then takes what is added for its own.
   */
  private check(result: Uint8Array): void {
    const { file } = this;
    const refuse = (): never => {
      throw new Error('update: this PDF is too damaged to add to it without changing it');
    };
    const next = attempt(() => new PdfFile(result));
    if (!next || next.repaired || next.pages.length !== file.pages.length) return refuse();
    if (!file.repaired) return;
    for (const [num] of file.index()) {
      if (!this.changed.has(num) && !sameObject(attempt(() => file.object(num)) ?? null, attempt(() => next.object(num)) ?? null)) refuse();
    }
  }

  /**
   * False for a page whose content can't be read to its end: what would be drawn
   * after it could land anywhere, or nowhere. An annotation can still be added.
   */
  canDrawOn(page: Page): boolean {
    try {
      this.contentOf(page);
      return true;
    } catch {
      return false;
    }
  }

  /** The page's content, read once, and what it leaves open. */
  private contentOf(page: Page): PageContent {
    const change = this.change(page);
    if (change.content) return change.content;
    const refs = contentRefs(page.dict);
    let size = 0;
    const parts = refs.map((ref) => {
      const stream = this.file.resolve(ref);
      const part = stream instanceof Stream ? this.file.data(stream) : EMPTY;
      if ((size += part.length) > LARGEST) throw new Error('update: the content of the page is larger than any page needs');
      return part;
    });
    const loose = looseEnds(joinContent(parts));
    if (loose.states > DEEPEST_STATES) throw new Error('update: the page opens more graphics states than any reader keeps');
    return (change.content = { refs, parts, loose });
  }

  /**
   * The page's content between a q and as many Q as it needs, then the forms.
   * The page's own streams are used as they are, with one exception: a Q that
   * closes a state the page never opened. Readers ignore it, but behind our q
   * it would close ours, so the stream it stands in is written anew without it.
   */
  private wrapped(page: Page, drawn: string[]): PdfValue[] {
    const { refs, parts, loose } = this.contentOf(page);
    let start = 0;
    const own = refs.map((ref, i) => {
      const part = parts[i]!;
      const strays = loose.strayRestores.filter((at) => at >= start && at < start + part.length).map((at) => at - start);
      start += part.length + 1;
      if (!strays.length) return ref;
      const mended = part.slice();
      for (const at of strays) mended[at] = SPACE;
      return this.stream({}, mended);
    });
    const end = `${loose.closing}\n${'Q '.repeat(1 + loose.states)}\n${drawn.join('\n')}\n`;
    return [this.stream({}, latin1Bytes('q\n')), ...own, this.stream({}, latin1Bytes(end))];
  }

  private appended(): Uint8Array {
    const { file } = this;
    const parts = new Output(file.bytes);
    parts.text(endsWithNewline(file.bytes) ? '' : '\n');
    const at = this.writeObjects(parts, file.shift);
    const trailer = this.trailer();
    trailer.entries.set('Prev', file.lastXref);
    if (file.xrefIsStream) this.xrefStream(parts, trailer, at);
    else this.xrefTable(parts, trailer, at);
    return parts.done();
  }

  /** A repaired file has no usable cross-reference data to point back to, so all of its objects are listed anew. */
  private whole(): Uint8Array {
    const { file } = this;
    const parts = new Output(file.bytes);
    parts.text('\n');
    const rows = new Map<number, Row>();
    for (const [num, place] of file.index()) rows.set(num, 'at' in place ? [1, place.at - file.shift, place.gen] : [2, place.within, place.index]);
    for (const [num, row] of this.writeObjects(parts, file.shift)) rows.set(num, row);
    const trailer = this.trailer();
    if ([...rows.values()].some(([type]) => type === 2)) this.xrefStream(parts, trailer, rows);
    else this.xrefTable(parts, trailer, rows);
    return parts.done();
  }

  private writeObjects(parts: Output, shift: number): Map<number, Row> {
    const rows = new Map<number, Row>();
    for (const [num, { gen, body }] of [...this.changed].sort(([a], [b]) => a - b)) {
      rows.set(num, [1, parts.size - shift, gen]);
      parts.text(`${num} ${gen} obj\n`);
      parts.push(body);
      parts.text('\nendobj\n');
    }
    return rows;
  }

  private trailer(): Dict {
    const { trailer } = this.file;
    const own = new Dict();
    for (const key of ['Root', 'Info']) {
      const value = trailer.raw(key);
      if (value !== undefined) own.entries.set(key, value);
    }
    own.entries.set('Size', this.next);
    // The first half of the ID names the document, the second this version of it.
    const id = trailer.array('ID')?.[0];
    const digest = md5(concat([...this.changed.values()].map(({ body }) => body)));
    own.entries.set('ID', [id instanceof PdfString ? id : new PdfString(digest), new PdfString(digest)]);
    return own;
  }

  private xrefTable(parts: Output, trailer: Dict, rows: Map<number, Row>): void {
    const at = parts.size - this.file.shift;
    // The head of the free list belongs into every table; strict readers look for it.
    rows.set(0, [0, 0, 65535]);
    parts.text('xref\n');
    for (const [first, run] of runs(rows)) {
      parts.text(`${first} ${run.length}\n`);
      for (const [type, offset, gen] of run) parts.text(`${String(offset).padStart(10, '0')} ${String(gen).padStart(5, '0')} ${type ? 'n' : 'f'} \n`);
    }
    parts.text('trailer\n');
    parts.push(serialize(trailer));
    parts.text(`\nstartxref\n${at}\n%%EOF\n`);
  }

  private xrefStream(parts: Output, trailer: Dict, rows: Map<number, Row>): void {
    const at = parts.size - this.file.shift;
    const num = this.next;
    rows.set(num, [1, at, 0]);
    if (this.file.repaired) rows.set(0, [0, 0, 65535]);
    const index: number[] = [];
    const data: number[] = [];
    for (const [first, run] of runs(rows)) {
      index.push(first, run.length);
      for (const [type, second, third] of run) data.push(type, second / 0x1000000, second >>> 16, second >>> 8, second, third >>> 8, third);
    }
    const packed = deflate(Uint8Array.from(data));
    const dict = dictOf({ Type: Name.of('XRef'), W: [1, 4, 2], Index: index, Filter: Name.of('FlateDecode'), Length: packed.length });
    for (const [key, value] of trailer.entries) dict.entries.set(key, value);
    dict.entries.set('Size', num + 1);
    parts.text(`${num} 0 obj\n`);
    parts.push(serialize(new Stream(dict, packed)));
    parts.text(`\nendobj\nstartxref\n${at}\n%%EOF\n`);
  }
}

/** type, offset or object stream, generation or index */
type Row = [type: 0 | 1 | 2, second: number, third: number];

function* runs(rows: Map<number, Row>): Iterable<[first: number, run: Row[]]> {
  let first = -1;
  let run: Row[] = [];
  for (const [num, row] of [...rows].sort(([a], [b]) => a - b)) {
    if (run.length && num === first + run.length) run.push(row);
    else {
      if (run.length) yield [first, run];
      first = num;
      run = [row];
    }
  }
  if (run.length) yield [first, run];
}

// ---- writing objects

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function sameObject(a: PdfValue, b: PdfValue): boolean {
  if (a instanceof Stream || b instanceof Stream) {
    return a instanceof Stream && b instanceof Stream && sameBytes(a.raw, b.raw) && sameBytes(serialize(a.dict), serialize(b.dict));
  }
  return sameBytes(serialize(a), serialize(b));
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

function copy(value: PdfValue): Dict {
  const dict = new Dict();
  if (value instanceof Dict) for (const [key, item] of value.entries) dict.entries.set(key, item);
  return dict;
}

export function serialize(value: PdfValue): Uint8Array {
  const parts = new Output();
  write(value, parts);
  return parts.done();
}

function write(value: PdfValue, out: Output): void {
  if (value === null || typeof value === 'boolean') out.text(String(value));
  else if (typeof value === 'number') out.text(numberText(value));
  else if (value instanceof Name) out.text(nameText(value.name));
  else if (value instanceof Ref) out.text(`${value.num} ${value.gen} R`);
  else if (value instanceof PdfString) out.text(`<${[...value.bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}>`);
  else if (Array.isArray(value)) {
    out.text('[');
    value.forEach((item, i) => {
      if (i) out.text(' ');
      write(item, out);
    });
    out.text(']');
  } else if (value instanceof Dict) {
    out.text('<<');
    for (const [key, item] of value.entries) {
      out.text(`${nameText(key)} `);
      write(item, out);
      out.text('\n');
    }
    out.text('>>');
  } else {
    write(value.dict, out);
    out.text('\nstream\n');
    out.push(value.raw);
    out.text('\nendstream');
  }
}

const nameText = (name: string): string =>
  '/' + name.replace(/[^!-~]|[#()<>[\]{}/%]/g, (char) => '#' + (char.charCodeAt(0) & 255).toString(16).padStart(2, '0'));

/** Six decimals for a matrix of our own: it needs more of them than a position. */
const precise = (value: number): string => (Number.isInteger(value) ? numberText(value) : value.toFixed(6).replace(/\.?0+$/, ''));

/**
 * A number exactly as it was read: a copied page must keep its size to the last digit.
 * Never with an exponent, which PDF doesn't know.
 */
function numberText(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const text = String(value);
  if (!text.includes('e')) return text;
  return Math.abs(value) < 1 ? value.toFixed(20).replace(/\.?0+$/, '') : BigInt(Math.trunc(value)).toString();
}

const endsWithNewline = (bytes: Uint8Array): boolean => bytes[bytes.length - 1] === 10 || bytes[bytes.length - 1] === 13;

function concat(parts: Uint8Array[]): Uint8Array {
  const all = new Output();
  for (const part of parts) all.push(part);
  return all.done();
}

class Output {
  private readonly parts: Uint8Array[] = [];
  size = 0;
  constructor(first?: Uint8Array) {
    if (first) this.push(first);
  }
  push(part: Uint8Array): void {
    this.parts.push(part);
    this.size += part.length;
  }
  text(text: string): void {
    if (text) this.push(latin1Bytes(text));
  }
  done(): Uint8Array {
    const all = new Uint8Array(this.size);
    let at = 0;
    for (const part of this.parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }
}
