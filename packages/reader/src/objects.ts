/**
 * The objects a PDF is made of (ISO 32000-2, 7.3). Everything else in the
 * reader speaks in these types.
 */

const MOST_NAMES = 20000;

/** A name such as /Type. Names are compared by their text; the common ones are kept, so a file holds each only once. */
export class Name {
  private static readonly known = new Map<string, Name>();
  private constructor(readonly name: string) {}
  static of(name: string): Name {
    let found = Name.known.get(name);
    if (!found) {
      found = new Name(name);
      // The table lives as long as the program: files with names without end must not fill it.
      if (Name.known.size < MOST_NAMES) Name.known.set(name, found);
    }
    return found;
  }
}

/** A reference to an indirect object, "12 0 R". */
export class Ref {
  constructor(readonly num: number, readonly gen: number) {}
}

/** A string: bytes, whose meaning depends on where they stand. */
export class PdfString {
  constructor(readonly bytes: Uint8Array) {}
  /** One character for each byte. */
  get latin1(): string {
    let text = '';
    for (const byte of this.bytes) text += String.fromCharCode(byte);
    return text;
  }
}

export type PdfValue = null | boolean | number | PdfString | Name | Ref | PdfValue[] | Dict | Stream;

/** Whoever can follow a reference: the open file. */
export interface Resolver {
  resolve(value: PdfValue | undefined): PdfValue;
}

export class Dict {
  readonly entries = new Map<string, PdfValue>();
  /** True when the file gave a key twice, with different values. The first one counts here; other readers take the last. */
  repeated = false;
  constructor(private readonly resolver?: Resolver) {}

  /** The entry with references followed; null when it is not there. */
  get(key: string): PdfValue {
    const value = this.entries.get(key);
    if (value === undefined) return null;
    return value instanceof Ref ? (this.resolver?.resolve(value) ?? null) : value;
  }
  /** The entry with the references inside its arrays followed, too: colour spaces and functions are nested lists of them. */
  value(key: string): PdfValue {
    return this.follow(this.entries.get(key) ?? null, 0);
  }
  private follow(value: PdfValue, depth: number): PdfValue {
    const found = value instanceof Ref ? (this.resolver?.resolve(value) ?? null) : value;
    return Array.isArray(found) && depth < 8 ? found.map((item) => this.follow(item, depth + 1)) : found;
  }
  /** The entry as it is written, references and all. */
  raw(key: string): PdfValue | undefined {
    return this.entries.get(key);
  }
  has(key: string): boolean {
    return this.entries.has(key);
  }
  number(key: string): number | undefined {
    const value = this.get(key);
    return typeof value === 'number' ? value : undefined;
  }
  name(key: string): string | undefined {
    const value = this.get(key);
    return value instanceof Name ? value.name : undefined;
  }
  dict(key: string): Dict | undefined {
    const value = this.get(key);
    return value instanceof Dict ? value : value instanceof Stream ? value.dict : undefined;
  }
  stream(key: string): Stream | undefined {
    const value = this.get(key);
    return value instanceof Stream ? value : undefined;
  }
  bool(key: string): boolean | undefined {
    const value = this.get(key);
    return typeof value === 'boolean' ? value : undefined;
  }
  string(key: string): PdfString | undefined {
    const value = this.get(key);
    return value instanceof PdfString ? value : undefined;
  }
  /** The entry as an array, each item with its reference followed. */
  array(key: string): PdfValue[] | undefined {
    const value = this.get(key);
    if (!Array.isArray(value)) return undefined;
    return value.map((item) => (item instanceof Ref ? (this.resolver?.resolve(item) ?? null) : item));
  }
  /** An array of numbers; undefined when anything in it is not a number. */
  numbers(key: string): number[] | undefined {
    const value = this.array(key);
    return value?.every((item) => typeof item === 'number') ? (value as number[]) : undefined;
  }
}

/** A dictionary with bytes behind it. `raw` is as stored in the file, still filtered (but already decrypted). */
export class Stream {
  constructor(readonly dict: Dict, readonly raw: Uint8Array) {}
}

export const isName = (value: PdfValue | undefined, name: string): boolean => value instanceof Name && value.name === name;

export function dictOf(entries: Record<string, PdfValue>): Dict {
  const dict = new Dict();
  for (const [key, value] of Object.entries(entries)) dict.entries.set(key, value);
  return dict;
}

/** An entry of a form field or of one of the fields above it, which hand their entries down (12.7.4.1); null when none has it. */
export function inherited(dict: Dict, key: string): PdfValue {
  let node: Dict | undefined = dict;
  for (let i = 0; node && i < 20; i++, node = node.dict('Parent')) if (node.has(key)) return node.get(key);
  return null;
}

/** One byte for each character: the text of operators and of names. */
export const latin1Bytes = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
