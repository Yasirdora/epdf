/** Character maps (ISO 32000-2, 9.7.5): which bytes make a code, and which CID or text it stands for. */
import { Name, PdfString, type PdfValue } from './objects.js';
import { END, Parser, Word } from './parser.js';

interface Range {
  low: number;
  high: number;
  cid: number;
}
interface CodeSpace {
  length: number;
  low: number;
  high: number;
}

/** Enough for every code of four bytes that a real map lists one by one. */
const MOST_CODES = 1 << 21;
/** Every code is looked for in all of them; real maps have a handful. */
const MOST_SPACES = 1000;

export class CMap {
  vertical = false;
  readonly spaces: CodeSpace[] = [];
  readonly ranges: Range[] = [];
  readonly singles = new Map<number, number>();
  readonly texts = new Map<number, string>();
  private sorted = false;
  /** how many codes ranges may still spell out, all together */
  private room = MOST_CODES;

  /** Two bytes for each code, and the code is the CID. */
  static identity(vertical: boolean): CMap {
    const map = new CMap();
    map.vertical = vertical;
    map.spaces.push({ length: 2, low: 0, high: 0xffff });
    map.ranges.push({ low: 0, high: 0xffff, cid: 0 });
    return map;
  }

  static parse(bytes: Uint8Array, use: (name: string) => CMap | undefined): CMap {
    const map = new CMap();
    const parser = new Parser(bytes);
    let before: PdfValue | undefined;
    for (let token = parser.next(); token !== END; token = parser.next()) {
      if (token instanceof Word) map.section(token.word, parser, before, use);
      else {
        if (before instanceof Name && before.name === 'WMode' && typeof token === 'number') map.vertical = token === 1;
        before = token;
      }
    }
    return map;
  }

  private section(word: string, parser: Parser, before: PdfValue | undefined, use: (name: string) => CMap | undefined): void {
    if (word === 'usecmap' && before instanceof Name) {
      const other = use(before.name);
      if (other) {
        this.spaces.push(...other.spaces);
        this.ranges.push(...other.ranges);
        for (const [code, cid] of other.singles) this.singles.set(code, cid);
      }
      return;
    }
    if (!/^begin(codespacerange|cidrange|cidchar|bfrange|bfchar)$/.test(word)) return;
    const kind = word.slice(5);
    const count = kind.endsWith('range') && kind !== 'codespacerange' ? 3 : 2;
    for (;;) {
      const row: PdfValue[] = [];
      while (row.length < count) {
        const token = parser.next();
        if (token === END || token instanceof Word) return;
        row.push(token);
      }
      this.row(kind, row);
    }
  }

  private row(kind: string, [first, second, third]: PdfValue[]): void {
    if (!(first instanceof PdfString)) return;
    const low = number(first);
    if (kind === 'codespacerange' && second instanceof PdfString) {
      if (this.spaces.length >= MOST_SPACES) throw new Error('cmap: more code spaces than any font has');
      this.spaces.push({ length: first.bytes.length, low, high: number(second) });
    }
    else if (kind === 'cidchar' && typeof second === 'number') this.singles.set(low, second);
    else if (kind === 'cidrange' && second instanceof PdfString && typeof third === 'number') this.ranges.push({ low, high: number(second), cid: third });
    else if (kind === 'bfchar' && second instanceof PdfString) this.texts.set(low, utf16(second.bytes));
    else if (kind === 'bfrange' && second instanceof PdfString) {
      const high = Math.min(number(second), low + 0xffff);
      // Ranges may lie on top of each other, so the map alone doesn't bound the work.
      if ((this.room -= Math.max(0, high - low + 1)) < 0) throw new Error('cmap: more codes than any font has');
      if (Array.isArray(third)) third.forEach((item, i) => item instanceof PdfString && low + i <= high && this.texts.set(low + i, utf16(item.bytes)));
      else if (third instanceof PdfString) {
        const text = utf16(third.bytes);
        const last = text.length - 1;
        for (let code = low; code <= high; code++) this.texts.set(code, text.slice(0, last) + String.fromCharCode(text.charCodeAt(last) + code - low));
      }
    }
  }

  cid(code: number): number | undefined {
    const single = this.singles.get(code);
    if (single !== undefined) return single;
    if (!this.sorted) {
      this.ranges.sort((a, b) => a.low - b.low);
      this.sorted = true;
    }
    let from = 0;
    let to = this.ranges.length - 1;
    while (from <= to) {
      const middle = (from + to) >> 1;
      const range = this.ranges[middle]!;
      if (code < range.low) to = middle - 1;
      else if (code > range.high) from = middle + 1;
      else return range.cid + code - range.low;
    }
    // Some writers list their CIDs the way a ToUnicode map lists text.
    return this.texts.get(code)?.charCodeAt(0);
  }

  /** The next code in a string: its value and its length in bytes. A code outside every range is -1, the sign for "unknown". */
  read(bytes: Uint8Array, at: number): { code: number; length: number } {
    let code = 0;
    for (let length = 1; length <= 4 && at + length <= bytes.length; length++) {
      code = code * 256 + bytes[at + length - 1]!;
      if (this.spaces.some((space) => space.length === length && within(space, code))) return { code, length };
    }
    // A code that starts like those of a range is as long as they are, even if it goes wrong later (9.7.6.3).
    const first = bytes[at] ?? 0;
    const like = this.spaces.find(({ length, low, high }) => first >= Math.floor(low / 256 ** (length - 1)) && first <= Math.floor(high / 256 ** (length - 1)));
    const usual = like?.length ?? (this.spaces.length ? Math.min(...this.spaces.map((space) => space.length)) : 2);
    const length = Math.max(1, Math.min(bytes.length - at, usual));
    if (this.spaces.length) return { code: -1, length };
    code = 0;
    for (let i = 0; i < length; i++) code = code * 256 + bytes[at + i]!;
    return { code, length };
  }
}

/** Every byte of a code has to lie between those of the range's ends, not only the whole number. */
function within({ length, low, high }: CodeSpace, code: number): boolean {
  for (let i = 0, step = 1; i < length; i++, step *= 256) {
    const byte = Math.floor(code / step) & 255;
    if (byte < (Math.floor(low / step) & 255) || byte > (Math.floor(high / step) & 255)) return false;
  }
  return true;
}

function number({ bytes }: PdfString): number {
  let value = 0;
  for (const byte of bytes.subarray(0, 4)) value = value * 256 + byte;
  return value;
}

export function utf16(bytes: Uint8Array): string {
  if (bytes.length === 1) return String.fromCharCode(bytes[0]!);
  let text = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
  return text;
}
