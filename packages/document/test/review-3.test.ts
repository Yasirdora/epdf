/**
 * Faults found in the third review, each pinned by the test that proved it.
 */
import { describe, it, expect } from 'vitest';
import { LayoutDocument } from '../src/document.js';
import { breakLines } from '../src/line-break.js';
import { FontRegistry, Measurer } from '../src/measurer.js';

const latin1 = (u: Uint8Array) => [...u].map((b) => String.fromCharCode(b)).join('');
const pageCount = (pdf: Uint8Array) => Number(/\/Type \/Pages .*?\/Count (\d+)/.exec(latin1(pdf))![1]);

describe('tables on unusual input', () => {
  it('names the row when it has more cells than the table has columns', () => {
    const doc = new LayoutDocument();
    expect(() => doc.table({ columns: ['*', '*'], rows: [['a', 'b'], ['a', 'b', 'c']] })).toThrow(
      /table row 2 has 3 cells, but the table has 2 columns/,
    );
  });

  it('builds a table with no rows, and a row with fewer cells than columns', () => {
    const doc = new LayoutDocument();
    doc.table({ columns: ['*', '*'], rows: [] });
    doc.table({ columns: ['*', '*', '*'], rows: [['only one']] });
    doc.paragraph('after');
    expect(pageCount(doc.build())).toBe(1);
  });

  it('lays out a 20,000-row table in a few seconds', () => {
    const doc = new LayoutDocument();
    doc.table({
      columns: ['auto', '*', 60],
      header: 1,
      rows: [['No', 'Item', 'Sum'], ...Array.from({ length: 20000 }, (_, i) => [String(i + 1), `Item ${i + 1}`, '1.00'])],
    });
    const started = Date.now();
    const pdf = doc.build();
    expect(Date.now() - started).toBeLessThan(20000);
    expect(pageCount(pdf)).toBeGreaterThan(400);
  });
});

describe('paragraphs on unusual input', () => {
  it('builds empty text, whitespace only, line breaks only, and one very long word', () => {
    const doc = new LayoutDocument();
    doc.paragraph('');
    doc.paragraph('   \t  ');
    doc.paragraph('\n\n');
    doc.paragraph('x'.repeat(20000));
    doc.table({ columns: [20, '*'], rows: [['y'.repeat(500), 'z']] });
    expect(pageCount(doc.build())).toBeGreaterThanOrEqual(1);
  });

  it('keeps every character of a hard-split word, in order', () => {
    const measurer = new Measurer(new FontRegistry());
    const word = 'abcdefghij'.repeat(40);
    const lines = breakLines([{ text: word, font: 'Helvetica', size: 11, color: '#000000' }], measurer, {
      widthAt: () => 90,
      align: 'left',
      lineHeight: 1.25,
      fallback: { font: 'Helvetica', size: 11 },
    });
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.map((l) => l.runs.map((r) => r.text).join('')).join('')).toBe(word);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(90);
  });
});

describe('a document with no content', () => {
  it('is one blank page, not a file without pages', () => {
    const pdf = new LayoutDocument({ title: 'Empty' }).build();
    expect(pageCount(pdf)).toBe(1);
    expect(latin1(pdf)).toMatch(/\/Kids \[\d+ 0 R\]/);
  });
});
