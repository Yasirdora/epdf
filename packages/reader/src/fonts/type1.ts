import { charStrings } from './charstring.js';
import type { FontProgram } from './index.js';
import { standardName, standardStrings, expertEncoding } from './names.js';
import { defaultMatrix, matrix, program, type Matrix } from './program.js';
import { check, Reader, slice, unsupported, valid } from './reader.js';

const maxSize = 64 * 1024 * 1024;

function unpack(bytes: Uint8Array): Uint8Array {
  const input = new Reader(bytes);
  const out = new Uint8Array(bytes.length);
  let size = 0;
  let binary = false;
  while (input.left) {
    check(input.byte() === 128, 'bad PFB segment');
    const kind = input.byte();
    if (kind === 3) break;
    check(kind === 1 || kind === 2, 'bad PFB segment type');
    const length = input.byte() + input.byte() * 256 + input.byte() * 65536 + input.byte() * 16777216;
    // PDF writers sometimes strip the ASCII padding but leave its PFB header.
    if (binary && kind === 1 && (!length || length > input.left)) break;
    binary = kind === 2;
    out.set(input.take(length), size);
    size += length;
  }
  return out.subarray(0, size);
}

function hexDigit(b: number): number {
  if (b >= 48 && b <= 57) return b - 48;
  if (b >= 65 && b <= 70) return b - 55;
  if (b >= 97 && b <= 102) return b - 87;
  return -1;
}

function space(b: number): boolean {
  return b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
}

// Adobe Type 1 §7. Both ciphers update the state with the ciphertext byte.
function decrypt(data: Uint8Array, seed: number, skip: number, hex = false): Uint8Array {
  if (skip === -1) return data;
  check(valid(skip, data.length + 1), 'invalid lenIV');
  const out = new Uint8Array(data.length - skip);
  let pos = -skip;
  let high = -1;
  for (let i = 0; i < data.length; i++) {
    let b = data[i]!;
    if (hex) {
      if (space(b)) continue;
      const digit = hexDigit(b);
      if (digit < 0) break;
      if (high < 0) {
        high = digit;
        continue;
      }
      b = high * 16 + digit;
      high = -1;
    }
    if (pos >= 0) out[pos] = b ^ (seed >>> 8);
    pos++;
    seed = ((b + seed) * 52845 + 22719) & 65535;
  }
  check(pos >= 0, 'short encrypted data');
  return out.subarray(0, pos);
}

function delimiter(b: number): boolean {
  return space(b) || b === 37 || b === 40 || b === 41 || b === 47 || b === 60 || b === 62
    || b === 91 || b === 93 || b === 123 || b === 125;
}

// Only tokenize dictionary data. Never execute procedures from a font.
class Tokens extends Reader {
  next(): string {
    const bytes = this.bytes;
    while (this.left > 0) {
      const start = this.pos;
      const b = this.byte();
      if (space(b)) continue;
      if (b === 37) {
        while (this.left && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) this.pos++;
        continue;
      }
      if (b === 40) {
        let level = 1;
        while (level) {
          const c = this.byte();
          if (c === 92) this.byte();
          else if (c === 40) level++;
          else if (c === 41) level--;
        }
        continue;
      }
      if (b === 60 && bytes[this.pos] !== 60) {
        while (this.byte() !== 62) { /* hex string */ }
        continue;
      }
      if (b === 60 && bytes[this.pos] === 60) this.pos++;
      if (b === 47 || !delimiter(b)) {
        while (this.left && !delimiter(bytes[this.pos]!)) this.pos++;
      }
      check(this.pos - start <= 1024, 'oversized Type 1 token');
      return String.fromCharCode(...bytes.subarray(start, this.pos));
    }
    return '';
  }

  separator(): void {
    const b = this.byte();
    check(space(b), 'missing binary separator');
    if (b === 13 && this.bytes[this.pos] === 10) this.pos++;
  }

  number(): number {
    const token = this.next();
    const n = Number(token);
    check(token && Number.isFinite(n), 'bad Type 1 number');
    return n;
  }
}

class Type1Data {
  matrix: Matrix = defaultMatrix;
  lenIV = 4;
  encoding = new Map<number, string>();
  subrs = new Map<number, Uint8Array>();
  chars = new Map<string, Uint8Array>();

  private readEncoding(input: Tokens): void {
    const kind = input.next();
    this.encoding.clear();
    if (kind === 'StandardEncoding' || kind === 'ExpertEncoding') {
      for (let code = 0; code < 256; code++) {
        const name = kind === 'StandardEncoding' ? standardName(code) : standardStrings[expertEncoding[code]!];
        if (name) this.encoding.set(code, name);
      }
    } else if (kind === '[') {
      for (let code = 0; code <= 256; code++) {
        const name = input.next();
        if (name === ']') break;
        check(name.startsWith('/') && code < 256, 'bad Encoding array');
        this.encoding.set(code, name.slice(1));
      }
    } else if (!Number.isInteger(Number(kind))) {
      unsupported('Type 1 Encoding ' + kind);
    }
    while (input.left) {
      const saved = input.pos;
      const token = input.next();
      if (token === 'def' || token === 'ND') break;
      if (token === 'eexec' || token === '/FontMatrix' || token === '/CharStrings' || token === '/Private') {
        input.pos = saved;
        break;
      }
      if (token !== 'dup') continue;
      const code = input.next();
      const name = input.next();
      if (valid(Number(code), 256) && name.startsWith('/')) this.encoding.set(Number(code), name.slice(1));
    }
  }

  private binary(input: Tokens, length: number): Uint8Array {
    const command = input.next();
    if (command !== 'RD' && command !== '-|' && command !== '|-') {
      unsupported('Type 1 binary reader ' + command);
    }
    input.separator();
    check(valid(length, 65536), 'bad charstring size');
    return input.take(length);
  }

  parse(input: Tokens, encrypted: boolean): void {
    let section: 'dict' | 'subrs' | 'chars' = 'dict';
    let depth = 0;
    while (input.left) {
      const token = input.next();
      if (!token || token === 'closefile' || token === 'cleartomark') break;
      if (token === '{') depth++;
      if (token === '}') depth = Math.max(0, depth - 1);
      if (depth) continue;
      if (section === 'chars' && token.startsWith('/')) {
        const data = this.binary(input, input.number());
        check(this.chars.size < 65535, 'too many Type 1 glyphs');
        this.chars.set(token.slice(1), data);
      } else if (section === 'chars' && token === 'end') {
        break;
      } else if (token === '/CharStrings') {
        section = 'chars';
      } else if (token === '/Subrs') {
        section = 'subrs';
      } else if (section === 'subrs' && (token === 'def' || token === 'ND' || token === 'end')) {
        section = 'dict';
      } else if (section === 'subrs' && token === 'dup') {
        const index = input.number();
        check(valid(index, 65536), 'bad Type 1 Subr number');
        const code = this.binary(input, input.number());
        // A font may bring a second set for coarse printers, without flex and hints: the first one counts.
        if (!this.subrs.has(index)) this.subrs.set(index, code);
      } else if (token === '/lenIV') {
        this.lenIV = input.number();
        check(this.lenIV === -1 || valid(this.lenIV, 65536), 'bad lenIV');
      } else if (token === '/FontMatrix') {
        const open = input.next();
        check(open === '[' || open === '{', 'bad FontMatrix');
        this.matrix = matrix(Array.from({ length: 6 }, () => input.number()));
        check(input.next() === (open === '[' ? ']' : '}'), 'bad FontMatrix');
      } else if (token === '/Encoding') {
        this.readEncoding(input);
      } else if (token === '/FontType') {
        if (input.number() !== 1) unsupported('PostScript font type');
      } else if (token === 'eexec') {
        check(!encrypted, 'nested eexec');
        input.separator();
        let start = input.pos;
        while (start < input.bytes.length && space(input.bytes[start]!)) start++;
        const hex = input.bytes.subarray(start, start + 4).every(b => hexDigit(b) >= 0);
        const cipher = input.bytes.subarray(hex ? start : input.pos);
        this.parse(new Tokens(decrypt(cipher, 55665, 4, hex)), true);
        break;
      }
    }
  }
}

export function readType1(bytes: Uint8Array): FontProgram {
  check(bytes.length <= maxSize, 'oversized Type 1 font');
  const data = new Type1Data();
  data.parse(new Tokens(bytes[0] === 128 ? unpack(bytes) : bytes), false);
  check(data.chars.size, 'no Type 1 CharStrings');
  const names = ['.notdef'];
  for (const name of data.chars.keys()) if (name !== '.notdef') names.push(name);
  const cached = new Map<number, Uint8Array>();
  const local = (index: number) => {
    let result = cached.get(index);
    if (!result) {
      const bytes = data.subrs.get(index);
      check(bytes, 'missing Type 1 Subr');
      result = decrypt(bytes, 4330, data.lenIV);
      cached.set(index, result);
    }
    return result;
  };
  const font: FontProgram = program({
    kind: 'type1', glyphCount: names.length, matrix: data.matrix,
    nameOf: gid => names[gid],
    builtIn: code => font.byName(data.encoding.get(code) ?? '.notdef'),
    read: charStrings(gid => {
      const bytes = data.chars.get(names[gid]!);
      check(bytes);
      return { bytes: decrypt(bytes, 4330, data.lenIV), type1: true, local };
    }, name => font.byName(name)),
  });
  return font;
}
