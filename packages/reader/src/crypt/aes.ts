import { checkSize } from './bytes.js';

function double(x: number): number {
  return (x << 1) ^ (x & 0x80 ? 0x11b : 0);
}

function multiply(x: number, y: number): number {
  let result = 0;
  while (y) {
    if (y & 1) result ^= x;
    x = double(x);
    y >>>= 1;
  }
  return result;
}

// FIPS 197 §5.1.1. Raise to 254 in GF(2^8), then apply the affine map.
function substitute(x: number): number {
  let inverse = 1;
  for (let power = 254; power; power >>>= 1) {
    if (power & 1) inverse = multiply(inverse, x);
    x = multiply(x, x);
  }
  const repeated = inverse | (inverse << 8);
  return (inverse ^ (repeated >> 7) ^ (repeated >> 6)
    ^ (repeated >> 5) ^ (repeated >> 4) ^ 0x63) & 255;
}

const forward = Uint8Array.from({ length: 256 }, (_, x) => substitute(x));
const inverse = new Uint8Array(256);
forward.forEach((value, x) => { inverse[value] = x; });

function pack(a: number, b: number, c: number, d: number): number {
  return (a << 24) | (b << 16) | (c << 8) | d;
}

// Each table contributes one substituted byte to a mixed column (§5.1.3, §5.3.3).
function tables(box: Uint8Array, coefficients: number[]): Int32Array {
  const table = new Int32Array(4 * 256);
  for (let i = 0; i < 256; i++) {
    const x = box[i]!;
    let word = pack(multiply(x, coefficients[0]!), multiply(x, coefficients[1]!),
      multiply(x, coefficients[2]!), multiply(x, coefficients[3]!));
    for (let row = 0; row < 4; row++) {
      table[row * 256 + i] = word;
      word = (word >>> 8) | (word << 24);
    }
  }
  return table;
}

const enc = tables(forward, [2, 1, 1, 3]);
const dec = tables(inverse, [14, 9, 13, 11]);

function mix(t: Int32Array, a: number, b: number, c: number, d: number): number {
  return t[a >>> 24]! ^ t[256 + ((b >>> 16) & 255)]!
    ^ t[512 + ((c >>> 8) & 255)]! ^ t[768 + (d & 255)]!;
}

function sub(box: Uint8Array, a: number, b: number, c: number, d: number): number {
  return pack(box[a >>> 24]!, box[(b >>> 16) & 255]!, box[(c >>> 8) & 255]!, box[d & 255]!);
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// FIPS 197 §5.2, §5.3.5. The equivalent inverse cipher mixes intermediate keys.
function expand(key: Uint8Array, decrypt: boolean): Int32Array {
  if (key.length !== 16 && key.length !== 32) throw new Error('crypt: invalid AES key length');
  const count = key.length / 4;
  const words = new Int32Array((count + 7) * 4);
  const data = view(key);
  for (let i = 0; i < count; i++) words[i] = data.getInt32(4 * i);
  let constant = 1;
  for (let i = count; i < words.length; i++) {
    let x = words[i - 1]!;
    if (i % count === 0) {
      x = (x << 8) | (x >>> 24);
      x = sub(forward, x, x, x, x) ^ (constant << 24);
      constant = double(constant);
    } else if (count === 8 && i % count === 4) {
      x = sub(forward, x, x, x, x);
    }
    words[i] = words[i - count]! ^ x;
  }
  if (!decrypt) return words;
  const reversed = new Int32Array(words.length);
  for (let i = 0; i < words.length; i++) {
    let word = words[i]!;
    if (i >= 4 && i < words.length - 4) {
      const x = sub(forward, word, word, word, word);
      word = mix(dec, x, x, x, x);
    }
    reversed[words.length - 4 - (i & ~3) + i % 4] = word;
  }
  return reversed;
}

function block(state: Int32Array, keys: Int32Array, decrypt: boolean): void {
  const table = decrypt ? dec : enc;
  // Reading columns in reverse order turns ShiftRows into InvShiftRows (§5.3.1).
  const second = decrypt ? 3 : 1;
  const fourth = decrypt ? 1 : 3;
  let a = state[0]! ^ keys[0]!, b = state[second]! ^ keys[second]!;
  let c = state[2]! ^ keys[2]!, d = state[fourth]! ^ keys[fourth]!;
  let i = 4;
  for (; i < keys.length - 4; i += 4) {
    const nextA = mix(table, a, b, c, d) ^ keys[i]!;
    const nextB = mix(table, b, c, d, a) ^ keys[i + second]!;
    const nextC = mix(table, c, d, a, b) ^ keys[i + 2]!;
    d = mix(table, d, a, b, c) ^ keys[i + fourth]!;
    a = nextA;
    b = nextB;
    c = nextC;
  }
  const box = decrypt ? inverse : forward;
  state[0] = sub(box, a, b, c, d) ^ keys[i]!;
  state[second] = sub(box, b, c, d, a) ^ keys[i + second]!;
  state[2] = sub(box, c, d, a, b) ^ keys[i + 2]!;
  state[fourth] = sub(box, d, a, b, c) ^ keys[i + fourth]!;
}

// SP 800-38A §6.1–2. A missing IV selects ECB.
function transform(key: Uint8Array, input: Uint8Array, decrypt: boolean, iv?: Uint8Array): Uint8Array {
  checkSize(input.length);
  if (input.length % 16) throw new Error('crypt: incomplete AES block');
  if (iv && iv.length !== 16) throw new Error('crypt: invalid AES IV');
  const keys = expand(key, decrypt);
  const source = view(input);
  const output = new Uint8Array(input.length);
  const target = view(output);
  const state = new Int32Array(4);
  const chain = new Int32Array(4);
  if (iv) {
    const initial = view(iv);
    for (let i = 0; i < 4; i++) chain[i] = initial.getInt32(i * 4);
  }
  for (let offset = 0; offset < input.length; offset += 16) {
    for (let i = 0; i < 4; i++) {
      state[i] = source.getInt32(offset + i * 4) ^ (decrypt ? 0 : chain[i]!);
    }
    block(state, keys, decrypt);
    for (let i = 0; i < 4; i++) {
      const position = offset + i * 4;
      target.setInt32(position, state[i]! ^ (decrypt ? chain[i]! : 0));
      if (iv) chain[i] = decrypt ? source.getInt32(position) : state[i]!;
    }
  }
  return output;
}

export function aesEcb(key: Uint8Array, input: Uint8Array, decrypt: boolean): Uint8Array {
  return transform(key, input, decrypt);
}

export function encryptCbc(key: Uint8Array, iv: Uint8Array, input: Uint8Array, pad = false): Uint8Array {
  if (!pad) return transform(key, input, false, iv);
  const count = 16 - input.length % 16;
  checkSize(input.length + count);
  const padded = new Uint8Array(input.length + count);
  padded.set(input);
  padded.fill(count, input.length);
  return transform(key, padded, false, iv);
}

export function decryptCbc(key: Uint8Array, iv: Uint8Array, input: Uint8Array, unpad = false): Uint8Array {
  const output = transform(key, input, true, iv);
  if (!unpad || !output.length) return output;
  const count = output[output.length - 1]!;
  if (count < 1 || count > 16) return output;
  for (let i = output.length - count; i < output.length; i++) {
    if (output[i] !== count) return output;
  }
  return output.subarray(0, output.length - count);
}
