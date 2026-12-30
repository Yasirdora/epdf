/**
 * Adds to a PDF without changing one byte of it (ISO 32000-2, 7.5.6): new and
 * replaced objects go behind the end of the file, followed by a cross-reference
 * section that points back to the old one. What was sent stays in the file
 * exactly as it was, and whoever has the original can prove it.
 */
import { deflate } from '@epdf/core';
import { md5 } from './crypt/md5.js';
import type { Page, PdfFile } from './file.js';
import type { Matrix } from './matrix.js';
import { Dict, Name, PdfString, Ref, Stream, type PdfValue } from './objects.js';
import { END, Parser, Word } from './parser.js';

export class Update {
  private readonly changed = new Map<number, { gen: number; body: Uint8Array }>();
  private readonly pages = new Map<Page, { dict: Dict; before: Ref; after: string[] }>();
  private next: number;

  constructor(private readonly file: PdfFile) {
    if (file.encrypted) throw new Error('update: adding to an encrypted PDF is not supported');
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
   * Draws a form on top of a page. The page's own content is wrapped in q and Q,
   * so nothing it leaves behind (a moved origin, a clip) reaches the form.
   */
  draw(page: Page, form: Ref, matrix: Matrix): void {
    if (!page.ref) throw new Error('update: this page is not an object of its own; adding to it is not supported');
    let state = this.pages.get(page);
    if (!state) {
      state = { dict: copy(page.dict), before: this.stream({}, latin1('q\n')), after: [] };
      this.pages.set(page, state);
    }
    const resources = copy(this.file.resolve(state.dict.raw('Resources') ?? null) ?? page.resources ?? null);
    if (!resources.entries.size && page.resources) for (const [key, value] of page.resources.entries) resources.entries.set(key, value);
    const forms = copy(this.file.resolve(resources.raw('XObject')));
    let name = `ePDF${forms.entries.size + 1}`;
    while (forms.has(name)) name += '_';
    forms.entries.set(name, form);
    resources.entries.set('XObject', forms);
    state.dict.entries.set('Resources', resources);
    state.after.push(`q ${matrix.map(precise).join(' ')} cm /${name} Do Q`);
  }

  /** The whole file: the original, then everything that is new. */
  bytes(): Uint8Array {
    for (const [page, { dict, before, after }] of this.pages) {
      const own = contentRefs(page.dict);
      const end = 'Q '.repeat(1 + this.openStates(page)) + '\n' + after.join('\n') + '\n';
      dict.entries.set('Contents', [before, ...own, this.stream({}, latin1(end))]);
      this.replace(page.ref!, dict);
    }
    this.pages.clear();
    return this.file.repaired ? this.whole() : this.appended();
  }

  /** How many graphics states the page's content opens and never closes. */
  private openStates(page: Page): number {
    let open = 0;
    for (const stream of contentStreams(this.file, page.dict)) {
      const parser = new Parser(this.file.data(stream));
      for (let token = parser.next(); token !== END; token = parser.next()) {
        if (!(token instanceof Word)) continue;
        if (token.word === 'q') open++;
        else if (token.word === 'Q' && open) open--;
        else if (token.word === 'ID') skipInlinePicture(parser);
      }
    }
    return Math.min(open, 500);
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

// ---- a page's content

function contentRefs(dict: Dict): PdfValue[] {
  const raw = dict.raw('Contents');
  if (raw === undefined || raw === null) return [];
  const value = dict.get('Contents');
  return Array.isArray(value) ? value : [raw];
}

export function contentStreams(file: PdfFile, dict: Dict): Stream[] {
  return contentRefs(dict).map((item) => file.resolve(item)).filter((item): item is Stream => item instanceof Stream);
}

/** After ID and one space come raw bytes until EI stands alone (8.9.7). Returns them. */
export function skipInlinePicture(parser: Parser): Uint8Array {
  const { bytes, end } = parser;
  const from = parser.at + 1;
  const space = (at: number): boolean => at >= end || bytes[at]! === 32 || (bytes[at]! >= 9 && bytes[at]! <= 13) || bytes[at] === 0;
  for (let at = from; at + 1 < end; at++) {
    if (bytes[at] !== 69 || bytes[at + 1] !== 73 || !space(at + 2) || !(space(at - 1) || at === from)) continue;
    // EI can stand in the picture's own bytes; real content that follows is plain text.
    let text = true;
    for (let i = at + 2; i < Math.min(end, at + 12); i++) if (bytes[i]! > 126 || (bytes[i]! < 32 && !space(i))) text = false;
    if (!text) continue;
    parser.at = at + 2;
    return bytes.subarray(from, space(at - 1) && at > from ? at - 1 : at);
  }
  parser.at = end;
  return bytes.subarray(from, end);
}

// ---- writing objects

export function dictOf(entries: Record<string, PdfValue>): Dict {
  const dict = new Dict();
  for (const [key, value] of Object.entries(entries)) dict.entries.set(key, value);
  return dict;
}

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
  else if (typeof value === 'number') out.text(precise(value));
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

/** Six decimals: a matrix needs more of them than a position. */
const precise = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(6).replace(/\.?0+$/, ''));

const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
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
    if (text) this.push(latin1(text));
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
