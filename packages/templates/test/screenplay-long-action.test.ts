/**
 * Third review: a block of action longer than a page must still end.
 */
import { describe, it, expect } from 'vitest';
import { inflateZlib } from '@epdf/core';
import { screenplayDocument } from '../src/screenplay.js';

const latin1 = (u: Uint8Array) => [...u].map((b) => String.fromCharCode(b)).join('');
const pageCount = (u: Uint8Array) => (latin1(u).match(/\/Type \/Page[^s]/g) ?? []).length;

function pageText(pdf: Uint8Array): string {
  const s = latin1(pdf);
  let out = '';
  const re = /stream\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('\nendstream', start);
    try {
      const text = latin1(inflateZlib(Uint8Array.from(s.slice(start, end), (c) => c.charCodeAt(0))));
      if (text.includes('BT')) out += text;
    } catch { /* not a compressed text stream */ }
  }
  return out;
}

describe('screenplay: an action block longer than a page', () => {
  // 55 lines on a 54-line page left one line over, which may not stand alone,
  // so the old code broke the page and tried again, without end.
  for (const count of [55, 56, 109, 163]) {
    it(`finishes and keeps all ${count} lines`, () => {
      // 60 characters fill a line of action exactly, so each word is one line
      const word = (i: number) => `L${i}`.padEnd(60, 'x');
      const source = Array.from({ length: count }, (_, i) => word(i + 1)).join(' ') + '\n';
      const { doc } = screenplayDocument(source, { titlePage: false });
      const pdf = doc.build();
      expect(pageCount(pdf)).toBe(Math.ceil(count / 54));
      const text = pageText(pdf);
      for (let i = 1; i <= count; i++) expect(text).toContain(`(${word(i)})`);
    });
  }
});
