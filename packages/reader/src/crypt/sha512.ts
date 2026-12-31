import { digest, padHash } from './bytes.js';
import { high } from './sha256.js';

// FIPS 180-4 §4.2.3
const low = new Uint32Array([
  0xd728ae22, 0x23ef65cd, 0xec4d3b2f, 0x8189dbbc, 0xf348b538, 0xb605d019, 0xaf194f9b, 0xda6d8118,
  0xa3030242, 0x45706fbe, 0x4ee4b28c, 0xd5ffb4e2, 0xf27b896f, 0x3b1696b1, 0x25c71235, 0xcf692694,
  0x9ef14ad2, 0x384f25e3, 0x8b8cd5b5, 0x77ac9c65, 0x592b0275, 0x6ea6e483, 0xbd41fbd4, 0x831153b5,
  0xee66dfab, 0x2db43210, 0x98fb213f, 0xbeef0ee4, 0x3da88fc2, 0x930aa725, 0xe003826f, 0x0a0e6e70,
  0x46d22ffc, 0x5c26c926, 0x5ac42aed, 0x9d95b3df, 0x8baf63de, 0x3c77b2a8, 0x47edaee6, 0x1482353b,
  0x4cf10364, 0xbc423001, 0xd0f89791, 0x0654be30, 0xd6ef5218, 0x5565a910, 0x5771202a, 0x32bbd1b8,
  0xb8d2d0c8, 0x5141ab53, 0xdf8eeb99, 0xe19b48a8, 0xc5c95a63, 0xe3418acb, 0x7763e373, 0xd6b2b8a3,
  0x5defb2fc, 0x43172f60, 0xa1f0ab72, 0x1a6439ec, 0x23631e28, 0xde82bde9, 0xb2c67915, 0xe372532b,
  0xea26619c, 0x21c0c207, 0xcde0eb1e, 0xee6ed178, 0x72176fba, 0xa2c898a6, 0xbef90dae, 0x131c471b,
  0x23047d84, 0x40c72493, 0x15c9bebc, 0x9c100d4c, 0xcb3e42b6, 0xfc657e2a, 0x3ad6faec, 0x4a475817,
]);

const initial512 = [
  0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
  0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179,
];

const initial384 = [
  0xcbbb9d5d, 0xc1059ed8, 0x629a292a, 0x367cd507, 0x9159015a, 0x3070dd17, 0x152fecd8, 0xf70e5939,
  0x67332667, 0xffc00b31, 0x8eb44a87, 0x68581511, 0xdb0c2e0d, 0x64f98fa7, 0x47b5481d, 0xbefa4fa4,
];

const base = 2 ** 32;

// One half of a rotated word. Exchange the halves for rotations over 32 bits.
function rotate(x: number, y: number, n: number): number {
  return (x >>> n) | (y << (32 - n));
}

function schedule(data: DataView, offset: number, w: Uint32Array): void {
  for (let i = 0; i < 32; i++) w[i] = data.getUint32(offset + 4 * i);
  for (let i = 32; i < 160; i += 2) {
    const x = w[i - 30]!, xl = w[i - 29]!, y = w[i - 4]!, yl = w[i - 3]!;
    const s0 = rotate(x, xl, 1) ^ rotate(x, xl, 8) ^ (x >>> 7);
    const s0l = rotate(xl, x, 1) ^ rotate(xl, x, 8) ^ rotate(xl, x, 7);
    const s1 = rotate(y, yl, 19) ^ rotate(yl, y, 29) ^ (y >>> 6);
    const s1l = rotate(yl, y, 19) ^ rotate(y, yl, 29) ^ rotate(yl, y, 6);
    const sum = w[i - 31]! + w[i - 13]! + (s0l >>> 0) + (s1l >>> 0);
    w[i + 1] = sum;
    w[i] = w[i - 32]! + w[i - 14]! + s0 + s1 + Math.floor(sum / base);
  }
}

function sigma0(x: number, y: number): number {
  return rotate(x, y, 28) ^ rotate(y, x, 2) ^ rotate(y, x, 7);
}

function sigma1(x: number, y: number): number {
  return rotate(x, y, 14) ^ rotate(x, y, 18) ^ rotate(y, x, 9);
}

function choose(x: number, y: number, z: number): number {
  return (x & y) ^ (~x & z);
}

function majority(x: number, y: number, z: number): number {
  return (x & y) ^ (x & z) ^ (y & z);
}

// FIPS 180-4 §6.4–5. Keep low halves unsigned until their carries are consumed.
function compress(state: Uint32Array, w: Uint32Array, work: Uint32Array): void {
  work.set(state);
  for (let i = 0; i < 80; i++) {
    const a = work[0]!, al = work[1]!, e = work[8]!, el = work[9]!;
    const t1l = work[15]! + (sigma1(el, e) >>> 0)
      + (choose(el, work[11]!, work[13]!) >>> 0) + low[i]! + w[2 * i + 1]!;
    const t1 = work[14]! + sigma1(e, el) + choose(e, work[10]!, work[12]!)
      + high[i]! + w[2 * i]! + Math.floor(t1l / base);
    const nextLow = (t1l >>> 0) + (sigma0(al, a) >>> 0)
      + (majority(al, work[3]!, work[5]!) >>> 0);
    const nextHigh = t1 + sigma0(a, al) + majority(a, work[2]!, work[4]!)
      + Math.floor(nextLow / base);
    const sum = work[7]! + (t1l >>> 0);
    work.copyWithin(2, 0, 14);
    work[8] = work[8]! + t1 + Math.floor(sum / base);
    work[9] = sum;
    work[0] = nextHigh;
    work[1] = nextLow;
  }
  for (let i = 0; i < 16; i += 2) {
    const sum = state[i + 1]! + work[i + 1]!;
    state[i] = state[i]! + work[i]! + Math.floor(sum / base);
    state[i + 1] = sum;
  }
}

function hash(input: Uint8Array, initial: number[], words: number): Uint8Array {
  const data = padHash(input, 128);
  const state = new Uint32Array(initial);
  const w = new Uint32Array(160);
  const work = new Uint32Array(16);
  for (let offset = 0; offset < data.byteLength; offset += 128) {
    schedule(data, offset, w);
    compress(state, w, work);
  }
  return digest(new Int32Array(state.buffer, 0, words));
}

export function sha512(input: Uint8Array): Uint8Array {
  return hash(input, initial512, 16);
}

export function sha384(input: Uint8Array): Uint8Array {
  return hash(input, initial384, 12);
}
