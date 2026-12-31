import type { FontProgram, Outline } from './index.js';
import { check, recover, valid } from './reader.js';

export type Matrix = FontProgram['matrix'];
export const defaultMatrix: Matrix = [0.001, 0, 0, 0.001, 0, 0];

export function matrix(values: number[]): Matrix {
  check(values.length === 6 && values.every(Number.isFinite), 'bad FontMatrix');
  return [values[0]!, values[1]!, values[2]!, values[3]!, values[4]!, values[5]!];
}

export interface Glyph {
  path: Outline;
  width?: number;
  /** its instructions make no sense; the path is empty */
  damaged?: boolean;
}

interface Source {
  kind: FontProgram['kind'];
  matrix: Matrix;
  glyphCount: number;
  read(gid: number): Glyph;
  advance?(gid: number): number | undefined;
  nameOf(gid: number): string | undefined;
  byCid?(cid: number): number;
  builtIn?(code: number): number;
}

export function program(source: Source): FontProgram {
  const { kind, matrix, glyphCount } = source;
  const cache = new Map<number, Glyph>();
  let size = 0;
  function glyph(gid: number): Glyph {
    if (!valid(gid, glyphCount)) return { path: [] };
    const hit = cache.get(gid);
    if (hit) return hit;
    const result = recover<Glyph>(() => source.read(gid), { path: [], damaged: true });
    // Limit retained outlines even when many glyphs expand the same subroutines.
    size += result.path.length;
    if (size > 2_000_000) {
      cache.clear();
      size = result.path.length;
    }
    cache.set(gid, result);
    return result;
  }

  let names: Map<string, number> | undefined;
  const absent = () => 0;
  return {
    kind, matrix, glyphCount, isCid: !!source.byCid,
    outline: gid => glyph(gid).path.slice(),
    damaged: gid => glyph(gid).damaged ?? false,
    advance: gid => valid(gid, glyphCount)
      ? (source.advance ? source.advance(gid) : glyph(gid).width) : undefined,
    nameOf: gid => valid(gid, glyphCount) ? source.nameOf(gid) : undefined,
    byName(name) {
      if (!names) {
        names = new Map();
        for (let i = 0; i < glyphCount; i++) {
          const key = source.nameOf(i);
          if (key !== undefined && !names.has(key)) names.set(key, i);
        }
      }
      return names.get(name) ?? 0;
    },
    byCid: source.byCid ?? (cid => valid(cid, glyphCount) ? cid : 0),
    builtIn: code => valid(code, 256) ? source.builtIn?.(code) ?? 0 : 0,
    hasSymbolCmap: false, byUnicode: absent, bySymbolCode: absent, byMacCode: absent,
  };
}
