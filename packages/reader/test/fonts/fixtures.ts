export const text = (s: string) => Array.from(s, c => c.charCodeAt(0));
export const word = (n: number) => [(n >>> 8) & 255, n & 255];
export const long = (n: number) => [...word(n >>> 16), ...word(n)];
export const zeros = (n: number) => Array<number>(n).fill(0);

export function sfnt(version: string, tables: Record<string, number[]>, collection = false) {
  const count = Object.keys(tables).length;
  const header = collection ? [...text('ttcf'), ...long(65536), ...long(1), ...long(16)] : [];
  header.push(...text(version), ...word(count), ...zeros(6));
  const start = header.length + 16 * count;
  const data: number[] = [];
  for (const [tag, bytes] of Object.entries(tables)) {
    header.push(...text(tag), ...long(0), ...long(start + data.length), ...long(bytes.length));
    data.push(...bytes);
  }
  return Uint8Array.from(header.concat(data));
}

export function mapping(...entries: [number, number, number[]][]) {
  const header = [0, 0, ...word(entries.length)];
  const body: number[] = [];
  for (const [platform, encoding, bytes] of entries) {
    header.push(...word(platform), ...word(encoding), ...long(4 + 8 * entries.length + body.length));
    body.push(...bytes);
  }
  return header.concat(body);
}

export function numbers(...values: number[]): number[] {
  return values.flatMap(n => {
    if (Math.abs(n) <= 107) return [139 + n];
    if (Math.abs(n) <= 1131) {
      const v = Math.abs(n) - 108;
      return [(n > 0 ? 247 : 251) + (v >> 8), v & 255];
    }
    return [28, ...word(n)];
  });
}
