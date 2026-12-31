import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { openFont, type Outline } from '../../src/fonts/index.js';

function bounds(path: Outline): number[] {
  const x: number[] = [], y: number[] = [];
  for (let i = 0; i < path.length;) {
    const op = path[i++]!;
    for (let pair = 0; pair < (op === 3 ? 0 : op === 2 ? 3 : 1); pair++) {
      x.push(path[i++]!);
      y.push(path[i++]!);
    }
  }
  return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
}

const root = '/System/Library/Fonts/';
for (const file of ['Supplemental/Arial.ttf', 'Geneva.ttf', 'Menlo.ttc']) {
  it.skipIf(!existsSync(root + file))('matches glyf header boxes in ' + file, () => {
    const data = readFileSync(root + file);
    const font = openFont(data);
    const base = file.endsWith('.ttc') ? data.readUInt32BE(12) : 0;
    function table(tag: string) {
      for (let i = 0; i < data.readUInt16BE(base + 4); i++) {
        const p = base + 12 + i * 16;
        if (data.toString('ascii', p, p + 4) === tag) return data.readUInt32BE(p + 8);
      }
      throw new Error('missing ' + tag);
    }
    expect(font.kind).toBe('truetype');
    for (const letter of 'AHÉ') {
      const gid = font.byUnicode(letter.charCodeAt(0));
      expect(gid).toBeGreaterThan(0);
      const offset = data.readUInt16BE(table('head') + 50)
        ? data.readUInt32BE(table('loca') + 4 * gid) : data.readUInt16BE(table('loca') + 2 * gid) * 2;
      const header = table('glyf') + offset;
      const expected = [2, 4, 6, 8].map(n => data.readInt16BE(header + n));
      expect(bounds(font.outline(gid))).toEqual(expected);
      expect(font.advance(gid)).toBeGreaterThan(0);
    }
  });
}

// Independently measured using CTFontCreatePathForGlyph and CGPathGetBoundingBox at 1000 pt.
for (const [file, letter, expected] of [
  ['Supplemental/STIXGeneral.otf', 'A', [15, 0, 707, 674]],
  ['Supplemental/STIXGeneral.otf', 'e', [25, -10, 424, 460]],
  ['Hiragino Sans GB.ttc', '永', [38, -57, 978, 837]],
  ['AppleSDGothicNeo.ttc', '一', [62, 342, 803, 407]],
] as const) {
  it.skipIf(!existsSync(root + file))('matches Core Text for ' + letter + ' in ' + file, () => {
    const font = openFont(readFileSync(root + file));
    expect(font.kind).toBe('cff');
    const gid = font.byUnicode(letter.charCodeAt(0));
    expect(gid).toBeGreaterThan(0);
    expect(bounds(font.outline(gid))).toEqual(expected);
  });
}
