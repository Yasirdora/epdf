import { readCff } from './cff.js';
import { check, unsupported } from './reader.js';
import { readSfnt } from './sfnt.js';
import { readType1 } from './type1.js';

/** Glyph units. 0,x,y moves, 1,x,y draws a line, 2 draws a cubic with
 * two control points and an endpoint, and 3 closes the contour. */
export type Outline = number[];

export interface FontProgram {
  readonly kind: 'truetype' | 'cff' | 'type1';
  /** Glyph units to text space. CID outlines already include the FD transform. */
  readonly matrix: readonly [number, number, number, number, number, number];
  readonly glyphCount: number;
  readonly isCid: boolean;
  outline(gid: number): Outline;
  /** True for a glyph whose data can't be read: its outline is empty, but shouldn't be. */
  damaged(gid: number): boolean;
  advance(gid: number): number | undefined;
  nameOf(gid: number): string | undefined;
  byName(name: string): number;
  byCid(cid: number): number;
  byUnicode(code: number): number;
  bySymbolCode(code: number): number;
  byMacCode(code: number): number;
  builtIn(code: number): number;
  readonly hasSymbolCmap: boolean;
}

export function openFont(bytes: Uint8Array): FontProgram {
  check(bytes.length >= 4, 'short font header');
  const tag = String.fromCharCode(...bytes.subarray(0, 4));
  if (tag === '\x00\x01\x00\x00' || tag === 'true' || tag === 'OTTO' || tag === 'ttcf') {
    return readSfnt(bytes);
  }
  if (bytes[0] === 1) return readCff(bytes);
  let start = 0;
  while (start < bytes.length && bytes[start]! <= 32) start++;
  if (bytes[start] === 128 || bytes[start] === 37 || bytes[start] === 47
      || tag === 'dup ' || tag === 'dict' || (bytes[start]! >= 48 && bytes[start]! <= 57)) {
    return readType1(bytes.subarray(start));
  }
  return unsupported('font format');
}
