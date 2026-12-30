export function checkSize(size: number): void {
  if (size > 0x40000000) throw new Error('crypt: input too large');
}

export function join(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  checkSize(length);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function matches(bytes: Uint8Array, expected: Uint8Array): boolean {
  if (bytes.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < bytes.length; i++) difference |= bytes[i]! ^ expected[i]!;
  return difference === 0;
}

// RFC 1321 §3.1–2 and FIPS 180-4 §5.1. The high 64 bits for SHA-512 stay zero.
export function padHash(input: Uint8Array, block: 64 | 128, little = false): DataView {
  const length = Math.ceil((input.length + 1 + block / 8) / block) * block;
  checkSize(length);
  const bytes = new Uint8Array(length);
  bytes.set(input);
  bytes[input.length] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(length - (little ? 8 : 4), input.length << 3, little);
  view.setUint32(length - (little ? 4 : 8), input.length >>> 29, little);
  return view;
}

export function digest(words: Int32Array, little = false): Uint8Array {
  const bytes = new Uint8Array(words.byteLength);
  const view = new DataView(bytes.buffer);
  words.forEach((word, i) => view.setInt32(i * 4, word, little));
  return bytes;
}
