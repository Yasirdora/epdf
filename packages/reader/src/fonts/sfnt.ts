import { readCff } from './cff.js';
import { cmap } from './cmap.js';
import { glyf } from './glyf.js';
import type { FontProgram } from './index.js';
import { macNames } from './names.js';
import { program } from './program.js';
import { check, long, Reader, slice, unsupported, word } from './reader.js';

const empty = new Uint8Array();

function directory(bytes: Uint8Array, start: number) {
  const entries = new Map<string, { offset: number; length: number }>();
  const count = word(bytes, start + 4);
  check(count <= 4096 && start + 12 + count * 16 <= bytes.length, 'bad table directory');
  for (let i = 0; i < count; i++) {
    const pos = start + 12 + 16 * i;
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4));
    const offset = long(bytes, pos + 8);
    const length = long(bytes, pos + 12);
    entries.set(tag, { offset, length });
  }
  // A byte lost inside glyf moves every following table. Require both
  // the head magic and the maxp version at the displaced positions.
  const head = entries.get('head');
  const maxp = entries.get('maxp');
  const data = entries.get('glyf');
  const end = data ? data.offset + data.length : 0;
  const shifted = !!(end && head && maxp && head.length >= 16 && maxp.length >= 6
    && head.offset >= end && maxp.offset >= end && head.offset + 15 <= bytes.length
    && maxp.offset + 3 <= bytes.length && long(bytes, head.offset + 11) === 0x5f0f3cf5
    && long(bytes, maxp.offset - 1) === 0x10000);
  const tables = new Map<string, Uint8Array>();
  for (const [tag, entry] of entries) {
    const offset = shifted && entry.offset >= end ? entry.offset - 1 : entry.offset;
    const length = shifted && tag === 'glyf' ? entry.length - 1 : entry.length;
    if (length >= 0 && offset + length <= bytes.length) tables.set(tag, slice(bytes, offset, length));
  }
  return { tables, shifted };
}

function postNames(post: Uint8Array) {
  const version = post.length >= 4 ? long(post, 0) : 0;
  const count = version === 0x20000 && post.length >= 34 ? word(post, 32) : 0;
  const strings = new Reader(post, 34 + 2 * count);
  const custom: string[] = [];
  return (gid: number) => {
    if (version === 0x10000) return macNames[gid];
    if (gid >= count || 36 + gid * 2 > post.length) return undefined;
    const index = word(post, 34 + 2 * gid);
    if (index < 258) return macNames[index];
    while (custom.length <= index - 258 && strings.left > 0) {
      const size = strings.byte();
      if (size > strings.left) {
        strings.pos = post.length;
        break;
      }
      custom.push(String.fromCharCode(...strings.take(size)));
    }
    return custom[index - 258];
  };
}

function widths(hhea: Uint8Array, hmtx: Uint8Array) {
  const available = Math.floor((hmtx.length + 2) / 4);
  const count = Math.min(available, (hhea.length >= 36 && word(hhea, 34)) || available);
  return (gid: number) => count ? word(hmtx, 4 * Math.min(gid, count - 1)) : undefined;
}

export function readSfnt(bytes: Uint8Array): FontProgram {
  let start = 0;
  if (long(bytes, 0) === 0x74746366) {
    check(long(bytes, 8) > 0, 'empty collection');
    start = long(bytes, 12);
  }
  const version = long(bytes, start);
  const { tables, shifted } = directory(bytes, start);
  const width = widths(tables.get('hhea') ?? empty, tables.get('hmtx') ?? empty);
  const mapping = tables.get('cmap') ?? empty;
  if (version === 0x4f54544f) {
    const bytes = tables.get('CFF ');
    if (!bytes) return unsupported(tables.has('CFF2') ? 'CFF2' : 'OpenType outline format');
    const font = readCff(bytes);
    return {
      ...font, ...cmap(mapping, font.glyphCount),
      advance: gid => Number.isInteger(gid) && gid >= 0 && gid < font.glyphCount
        ? width(gid) ?? font.advance(gid) : undefined,
    };
  }
  if (version !== 0x10000 && version !== 0x74727565) return unsupported('sfnt version');
  const head = tables.get('head');
  const maxp = tables.get('maxp');
  const data = tables.get('glyf');
  const loca = tables.get('loca');
  check(head && maxp && data && loca, 'missing TrueType table');
  const units = word(head, 18);
  let format = word(head, 50);
  const glyphCount = word(maxp, 4);
  // The offsets themselves decide: a font whose header names the wrong kind would lose half its glyphs.
  if (format !== 1 && loca.length === 4 * (glyphCount + 1) && ascending(loca, data.length)) format = 1;
  check(units && glyphCount && format <= 1, 'bad TrueType header');
  const font = program({
    kind: 'truetype', glyphCount, matrix: [1 / units, 0, 0, 1 / units, 0, 0],
    nameOf: postNames(tables.get('post') ?? empty),
    ...glyf(data, loca, format === 1, glyphCount, width, shifted),
  });
  return { ...font, ...cmap(mapping, glyphCount) };
}

/** Do the 4-byte entries of a loca table rise from the start of glyf to its end, or close to it? */
function ascending(loca: Uint8Array, end: number): boolean {
  let last = 0;
  for (let at = 0; at < loca.length; at += 4) {
    const offset = long(loca, at);
    if (offset < last || offset > end) return false;
    last = offset;
  }
  return last > 0 && end - last < 4;
}
