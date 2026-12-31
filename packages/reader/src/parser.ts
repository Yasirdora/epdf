/**
 * Bytes to objects (ISO 32000-2, 7.2 and 7.3). The same parser reads the
 * file's objects and the operators of a page's content.
 */
import { Dict, Name, PdfString, Ref, type PdfValue, type Resolver } from './objects.js';

const enum Kind { Regular, Space, Delimiter }
const KIND = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) KIND[c] = Kind.Space;
for (const c of '()<>[]{}/%') KIND[c.charCodeAt(0)] = Kind.Delimiter;

export const isSpace = (byte: number | undefined): boolean => byte !== undefined && KIND[byte] === Kind.Space;

const hexValue = (byte: number): number =>
  byte >= 48 && byte <= 57 ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;

/** A bare word: an operator in a page's content, `obj` or `stream` in a file. */
export class Word {
  constructor(readonly word: string) {}
}
/** The end of the input. */
export const END = Symbol('end');
/** A bracket that closes something the parser did not open. */
const CLOSE_ARRAY = Symbol(']');
const CLOSE_DICT = Symbol('>>');

export type Token = PdfValue | Word | typeof END;
type Inner = Token | typeof CLOSE_ARRAY | typeof CLOSE_DICT;

/** Deeper nesting than any real file has; a hostile one ends here and not in a stack overflow. */
const DEEPEST = 200;

export class Parser {
  /** The brackets that the end of the input left open, in the order that closes them: `)]>>`. */
  unclosed = '';

  constructor(readonly bytes: Uint8Array, public at = 0, private readonly resolver?: Resolver, readonly end = bytes.length) {}

  skipSpace(): void {
    const { bytes, end } = this;
    while (this.at < end) {
      const byte = bytes[this.at]!;
      if (KIND[byte] === Kind.Space) this.at++;
      else if (byte === 37) while (this.at < end && bytes[this.at] !== 10 && bytes[this.at] !== 13) this.at++;
      else return;
    }
  }

  /** The next object or word. In a file `12 0 R` is one reference; a page's content has none. */
  next(): Token {
    for (;;) {
      const found = this.read(0);
      if (found !== CLOSE_ARRAY && found !== CLOSE_DICT) return found as Token;
    }
  }

  /** The next object; anything else counts as null. */
  value(): PdfValue {
    const found = this.next();
    return found === END || found instanceof Word ? null : found;
  }

  private read(depth: number): Inner {
    this.skipSpace();
    if (this.at >= this.end) return END;
    const { bytes } = this;
    const byte = bytes[this.at]!;
    switch (byte) {
      case 47: // /
        this.at++;
        return Name.of(this.nameText());
      case 40: // (
        return this.literal();
      case 60: // <
        if (bytes[this.at + 1] === 60) {
          this.at += 2;
          return this.dictionary(depth);
        }
        return this.hex();
      case 62: // >
        this.at += bytes[this.at + 1] === 62 ? 2 : 1;
        return CLOSE_DICT;
      case 91: // [
        this.at++;
        return this.list(depth);
      case 93: // ]
        this.at++;
        return CLOSE_ARRAY;
      case 41: case 123: case 125: // ) { }
        this.at++;
        return new Word(String.fromCharCode(byte));
    }
    if ((byte >= 48 && byte <= 57) || byte === 43 || byte === 45 || byte === 46) {
      const number = this.number();
      if (number !== undefined) return this.resolver && byte >= 48 && byte <= 57 ? this.reference(number) : number;
    }
    const word = this.regular();
    return word === 'true' ? true : word === 'false' ? false : word === 'null' ? null : new Word(word);
  }

  private regular(): string {
    const from = this.at;
    while (this.at < this.end && KIND[this.bytes[this.at]!] === Kind.Regular) this.at++;
    let text = '';
    for (let i = from; i < this.at; i++) text += String.fromCharCode(this.bytes[i]!);
    return text;
  }

  private nameText(): string {
    const text = this.regular();
    return text.includes('#') ? text.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : text;
  }

  /** Numbers as files really hold them: `--5`, `5-3` and `.` occur, and every reader takes them. */
  private number(): number | undefined {
    const { bytes, end } = this;
    const from = this.at;
    let at = from;
    let sign = 1;
    while (bytes[at] === 45 || bytes[at] === 43) if (bytes[at++] === 45) sign = -1;
    let value = 0;
    let digits = 0;
    for (; at < end; at++, digits++) {
      const digit = bytes[at]! - 48;
      if (digit < 0 || digit > 9) break;
      value = value * 10 + digit;
    }
    if (bytes[at] === 46) {
      at++;
      let scale = 1;
      for (; at < end; at++, digits++) {
        const digit = bytes[at]! - 48;
        if (digit < 0 || digit > 9) break;
        if (scale < 1e15) {
          value = value * 10 + digit;
          scale *= 10;
        }
      }
      value /= scale;
      if (!digits) digits = 1;
    }
    if (!digits) return undefined;
    if (bytes[at] === 45) while (at < end && (bytes[at] === 45 || (bytes[at]! >= 48 && bytes[at]! <= 57))) at++;
    if (at < end && KIND[bytes[at]!] === Kind.Regular && !this.wordMayFollow(at)) return undefined;
    this.at = at;
    return sign * value;
  }

  /** `0 0 1rg` is two things; `1a2` is one word. An operator may follow a number without a space, a digit may not follow a letter. */
  private wordMayFollow(at: number): boolean {
    for (let i = at; i < this.end && KIND[this.bytes[i]!] === Kind.Regular; i++) {
      const byte = this.bytes[i]!;
      if (byte >= 48 && byte <= 57) return false;
    }
    return true;
  }

  private reference(num: number): PdfValue {
    const back = this.at;
    if (Number.isInteger(num) && isSpace(this.bytes[this.at])) {
      this.skipSpace();
      const first = this.bytes[this.at];
      if (first !== undefined && first >= 48 && first <= 57) {
        const gen = this.number();
        if (gen !== undefined && Number.isInteger(gen) && isSpace(this.bytes[this.at])) {
          this.skipSpace();
          const after = this.bytes[this.at + 1];
          if (this.bytes[this.at] === 82 && (after === undefined || this.at + 1 >= this.end || KIND[after] !== Kind.Regular)) {
            this.at++;
            return new Ref(num, gen);
          }
        }
      }
    }
    this.at = back;
    return num;
  }

  private literal(): PdfString {
    const { bytes, end } = this;
    const out: number[] = [];
    let depth = 1;
    let at = this.at + 1;
    for (; at < end; at++) {
      let byte = bytes[at]!;
      if (byte === 40) depth++;
      else if (byte === 41 && --depth === 0) break;
      else if (byte === 13) {
        if (bytes[at + 1] === 10) at++;
        byte = 10;
      } else if (byte === 92) {
        if (++at >= end) break;
        byte = bytes[at]!;
        if (byte === 13) {
          if (bytes[at + 1] === 10) at++;
          continue;
        }
        if (byte === 10) continue;
        const escape = 'nrtbf'.indexOf(String.fromCharCode(byte));
        if (escape >= 0) byte = [10, 13, 9, 8, 12][escape]!;
        else if (byte >= 48 && byte <= 55) {
          let code = byte - 48;
          for (let i = 0; i < 2 && bytes[at + 1]! >= 48 && bytes[at + 1]! <= 55; i++) code = code * 8 + bytes[++at]! - 48;
          byte = code & 255;
        }
      }
      out.push(byte);
    }
    if (at >= end) this.unclosed += ')'.repeat(depth);
    this.at = at + 1;
    return new PdfString(Uint8Array.from(out));
  }

  private hex(): PdfString {
    const { bytes, end } = this;
    const out: number[] = [];
    let half = -1;
    let at = this.at + 1;
    for (; at < end && bytes[at] !== 62; at++) {
      const digit = hexValue(bytes[at]!);
      if (digit < 0) continue;
      if (half < 0) half = digit;
      else {
        out.push(half * 16 + digit);
        half = -1;
      }
    }
    if (half >= 0) out.push(half * 16);
    if (at >= end) this.unclosed += '>';
    this.at = at + 1;
    return new PdfString(Uint8Array.from(out));
  }

  private list(depth: number): PdfValue[] {
    const items: PdfValue[] = [];
    if (depth > DEEPEST) throw new Error('parser: nested too deeply');
    for (;;) {
      const item = this.read(depth + 1);
      if (item === END) this.unclosed += ']';
      if (item === END || item === CLOSE_ARRAY || item === CLOSE_DICT) return items;
      if (item instanceof Word) {
        if (isEndOfObject(item)) return this.giveBack(item), items;
        continue;
      }
      items.push(item as PdfValue);
    }
  }

  private dictionary(depth: number): Dict {
    const dict = new Dict(this.resolver);
    if (depth > DEEPEST) throw new Error('parser: nested too deeply');
    for (;;) {
      const key = this.read(depth + 1);
      if (key === END) this.unclosed += '>>';
      if (key === END || key === CLOSE_DICT) return dict;
      if (key instanceof Word && isEndOfObject(key)) return this.giveBack(key), dict;
      if (!(key instanceof Name)) continue;
      const value = this.read(depth + 1);
      if (value === END) this.unclosed += '>>';
      if (value === END || value === CLOSE_DICT) return dict;
      if (value instanceof Word) {
        if (isEndOfObject(value)) return this.giveBack(value), dict;
        continue;
      }
      if (value === CLOSE_ARRAY) continue;
      const before = dict.entries.get(key.name);
      if (before === undefined) dict.entries.set(key.name, value as PdfValue);
      else if (!sameSimpleValue(before, value as PdfValue)) dict.repeated = true;
    }
  }

  private giveBack(word: Word): void {
    this.at -= word.word.length;
  }
}

/** Equal numbers, names and references; anything larger counts as different. */
const sameSimpleValue = (a: PdfValue, b: PdfValue): boolean => a === b || (a instanceof Ref && b instanceof Ref && a.num === b.num && a.gen === b.gen);

const isEndOfObject = ({ word }: Word): boolean => word === 'endobj' || word === 'stream' || word === 'endstream';
