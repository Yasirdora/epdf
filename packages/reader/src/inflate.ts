/**
 * DEFLATE (RFC 1951) for reading. The writer's inflate in @epdf/core is
 * strict, because it checks our own output; this one is made for files of
 * others: fast, and a damaged stream gives what could be read before the
 * damage. `damaged` is called then, so the reader can say that something is missing.
 */
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Every code of up to `bits` bits looked up at once: symbol << 4 | length. */
interface Table {
  codes: Uint16Array;
  bits: number;
}

function makeTable(lengths: Uint8Array): Table {
  let bits = 1;
  for (const length of lengths) if (length > bits) bits = length;
  const codes = new Uint16Array(1 << bits);
  let code = 0;
  for (let length = 1, step = 2; length <= bits; length++, code <<= 1, step <<= 1) {
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      if (lengths[symbol] !== length) continue;
      let reversed = 0;
      for (let i = 0, rest = code; i < length; i++, rest >>= 1) reversed = (reversed << 1) | (rest & 1);
      for (let i = reversed; i < codes.length; i += step) codes[i] = (symbol << 4) | length;
      code++;
    }
  }
  return { codes, bits };
}

let fixed: { literals: Table; distances: Table } | undefined;
function fixedTables(): { literals: Table; distances: Table } {
  if (!fixed) {
    const lengths = new Uint8Array(288).fill(8);
    lengths.fill(9, 144, 256);
    lengths.fill(7, 256, 280);
    fixed = { literals: makeTable(lengths), distances: makeTable(new Uint8Array(30).fill(5)) };
  }
  return fixed;
}

/** The data was cut off or damaged; what came before it is good. */
class Damaged extends Error {}

export function inflate(input: Uint8Array, start = 0, largest = 1 << 29, damaged?: () => void): Uint8Array {
  let out = new Uint8Array(Math.min(largest, Math.max(1024, input.length * 4)));
  let size = 0;
  let at = start;
  let held = 0;
  let count = 0;

  const need = (bits: number): void => {
    while (count < bits) {
      if (at >= input.length) throw new Damaged();
      held |= input[at++]! << count;
      count += 8;
    }
  };
  const take = (bits: number): number => {
    if (!bits) return 0;
    need(bits);
    const value = held & ((1 << bits) - 1);
    held >>>= bits;
    count -= bits;
    return value;
  };
  const symbol = ({ codes, bits }: Table): number => {
    while (count < bits && at < input.length) {
      held |= input[at++]! << count;
      count += 8;
    }
    const entry = codes[held & ((1 << bits) - 1)]!;
    const length = entry & 15;
    if (!length || length > count) throw new Damaged();
    held >>>= length;
    count -= length;
    return entry >> 4;
  };
  const grow = (more: number): void => {
    if (size + more <= out.length) return;
    if (size + more > largest) throw new Error('inflate: a stream is larger than any page needs');
    const larger = new Uint8Array(Math.min(largest, Math.max(size + more, out.length * 2)));
    larger.set(out);
    out = larger;
  };

  const dynamicTables = (): { literals: Table; distances: Table } => {
    const literals = take(5) + 257;
    const distances = take(5) + 1;
    const codes = take(4) + 4;
    const own = new Uint8Array(19);
    for (let i = 0; i < codes; i++) own[CODE_LENGTH_ORDER[i]!] = take(3);
    const table = makeTable(own);
    const lengths = new Uint8Array(literals + distances);
    for (let i = 0; i < lengths.length;) {
      const code = symbol(table);
      if (code < 16) lengths[i++] = code;
      else {
        const value = code === 16 ? (lengths[i - 1] ?? 0) : 0;
        const repeat = code === 16 ? 3 + take(2) : code === 17 ? 3 + take(3) : 11 + take(7);
        lengths.fill(value, i, i + repeat);
        i += repeat;
      }
    }
    return { literals: makeTable(lengths.subarray(0, literals)), distances: makeTable(lengths.subarray(literals)) };
  };

  // True between two blocks. Data that ends there is whole: some writers never write the block that says "last".
  let between = true;
  try {
    for (let last = 0; !last;) {
      between = true;
      last = take(1);
      between = false;
      const type = take(2);
      if (type === 3) throw new Damaged();
      if (type === 0) {
        take(count & 7);
        const length = take(16);
        take(16);
        while (count >= 8 && at > start) (at--, (count -= 8));
        held = count = 0;
        const part = input.subarray(at, at + length);
        grow(part.length);
        out.set(part, size);
        size += part.length;
        at += length;
        if (part.length < length) throw new Damaged();
        continue;
      }
      const { literals, distances } = type === 1 ? fixedTables() : dynamicTables();
      for (;;) {
        const code = symbol(literals);
        if (code < 256) {
          if (size === out.length) grow(1);
          out[size++] = code;
          continue;
        }
        if (code === 256) break;
        const l = code - 257;
        if (l > 28) throw new Damaged();
        const length = LENGTH_BASE[l]! + take(LENGTH_EXTRA[l]!);
        const d = symbol(distances);
        if (d > 29) throw new Damaged();
        const distance = DISTANCE_BASE[d]! + take(DISTANCE_EXTRA[d]!);
        if (distance > size) throw new Damaged();
        grow(length);
        if (distance >= length) out.copyWithin(size, size - distance, size - distance + length);
        else for (let i = 0; i < length; i++) out[size + i] = out[size + i - distance]!;
        size += length;
      }
    }
  } catch (error) {
    if (!(error instanceof Damaged)) throw error;
    if (!between || !size) damaged?.();
  }
  return out.subarray(0, size);
}

/** With zlib's two header bytes (RFC 1950), or without them if a writer forgot them. */
export function inflateZlib(input: Uint8Array, damaged?: () => void): Uint8Array {
  let start = 0;
  while (start < 4 && (input[start] === 10 || input[start] === 13)) start++;
  const zlib = (input[start]! & 15) === 8 && ((input[start]! << 8) | input[start + 1]!) % 31 === 0;
  return inflate(input, zlib ? start + 2 : start, undefined, damaged);
}
