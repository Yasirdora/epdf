export class Damage extends Error {}

export function check(condition: unknown, message = 'invalid font data'): asserts condition {
  if (!condition) throw new Damage('fonts: ' + message);
}

export function unsupported(feature: string): never {
  throw new Error('fonts: ' + feature + ' not supported');
}

export function recover<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Damage) return fallback;
    throw error;
  }
}

export function valid(index: number, count: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < count;
}

export function slice(bytes: Uint8Array, start: number, size = bytes.length - start): Uint8Array {
  check(Number.isInteger(start) && Number.isInteger(size) && start >= 0 && size >= 0
    && start + size <= bytes.length, 'bad offset or length');
  return bytes.subarray(start, start + size);
}

export function word(bytes: Uint8Array, at: number): number {
  check(at >= 0 && at + 2 <= bytes.length, 'truncated word');
  return bytes[at]! * 256 + bytes[at + 1]!;
}

export function long(bytes: Uint8Array, at: number): number {
  return word(bytes, at) * 65536 + word(bytes, at + 2);
}

export class Reader {
  constructor(readonly bytes: Uint8Array, public pos = 0) {}

  get left(): number { return this.bytes.length - this.pos; }

  byte(): number {
    const b = this.bytes[this.pos++];
    check(b !== undefined, 'truncated font');
    return b;
  }

  signedByte(): number { return this.byte() << 24 >> 24; }

  uint16(): number { return this.byte() * 256 + this.byte(); }

  int16(): number { return this.uint16() << 16 >> 16; }

  int32(): number { return (this.uint16() << 16) | this.uint16(); }

  take(size: number): Uint8Array {
    const data = slice(this.bytes, this.pos, size);
    this.pos += size;
    return data;
  }
}
