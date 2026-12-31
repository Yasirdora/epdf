/** Files made to hang a reader or to fill its memory have to end, and soon. */
import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { CMap } from '../src/cmap.js';
import { PdfFile } from '../src/file.js';
import { Layers } from '../src/layers.js';
import { Name, Ref } from '../src/objects.js';
import { draw } from './helpers/canvas.js';
import { bytes, pdf, stream } from './helpers/pdf.js';

it('gives up a page of forms that draw each other without end, and says so', async () => {
  // Each form draws the next one twice: twenty-four deep, that is sixteen million forms.
  const forms: Record<number, string> = {};
  for (let i = 0; i < 24; i++) forms[6 + i] = stream(i < 23 ? '/F Do /F Do' : '0 0 1 1 re f', `/Subtype /Form /BBox [0 0 9 9] /Resources << /XObject << /F ${7 + i} 0 R >> >>`);
  const data = pdf({ replace: { 3: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /XObject << /F 6 0 R >> >> >>', 5: stream('/F Do'), ...forms } });
  const began = performance.now();
  const { missing } = await draw(data, 0, { timeLimit: 200 });
  expect(performance.now() - began).toBeLessThan(3000);
  expect(missing).toEqual(['the page was not done after 0.2 seconds; it is shown as far as it got']);
});

it('gives up a soft mask that masks itself, which is drawn without a pause', async () => {
  const state = '<< /SMask << /S /Luminosity /G 7 0 R >> >>';
  const mask = stream('/G gs /G gs 0 0 1 1 re f', '/Subtype /Form /BBox [0 0 9 9] /Resources << /ExtGState << /G 6 0 R >> >>');
  const data = pdf({ replace: { 3: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /ExtGState << /G 6 0 R >> >> >>', 5: stream('/G gs'), 6: state, 7: mask } });
  const began = performance.now();
  const { missing } = await draw(data, 0, { timeLimit: 200 });
  expect(performance.now() - began).toBeLessThan(3000);
  expect(missing.join()).toMatch(/not done after/);
});

it('refuses a character map whose ranges spell out more codes than any font has', () => {
  const ranges = '100 beginbfrange\n' + '<0000> <ffff> <0041>\n'.repeat(100) + 'endbfrange\n';
  expect(() => CMap.parse(bytes(ranges.repeat(40)), () => undefined)).toThrow(/more codes/);
});

it('ends a visibility expression that is built from shared parts', () => {
  // Thirty levels, each naming the next one twice: a thousand million terms.
  const levels: Record<number, string> = { 7: '<< /Type /OCMD /VE 8 0 R >>' };
  for (let i = 0; i < 30; i++) levels[8 + i] = i < 29 ? `[/Or ${9 + i} 0 R ${9 + i} 0 R]` : '[/Not 6 0 R]';
  const file = new PdfFile(pdf({ replace: { 1: '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R] /D << >> >> >>', 6: '<< /Type /OCG >>', ...levels } }));
  const began = performance.now();
  expect(new Layers(file).visible(new Ref(7, 0))).toBe(true);
  expect(performance.now() - began).toBeLessThan(1000);
});

it('does not keep every name of every file for ever', () => {
  for (let i = 0; i < 30000; i++) Name.of(`made-up-${i}`);
  expect((Name as unknown as { known: Map<string, Name> }).known.size).toBeLessThanOrEqual(20000);
  expect(Name.of('made-up-29999').name).toBe('made-up-29999');
});

it('does not believe a packed cross-reference stream that lists more objects than the file has bytes', () => {
  const bodies = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 200 300] >>', '<< /Type /Page /Parent 2 0 R >>'];
  let text = '%PDF-1.7\n';
  const rows = [0, 0, 0, 0];
  bodies.forEach((body, i) => {
    rows.push(1, text.length >> 8, text.length & 255, 0);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  rows.push(1, text.length >> 8, text.length & 255, 0);
  // Five rows that are true, then three million empty ones in a few kilobytes.
  const packed = deflateSync(Buffer.concat([Buffer.from(rows), Buffer.alloc(12_000_000)])).toString('latin1');
  const table = `4 0 obj\n${stream(packed, '/Type /XRef /W [1 2 1] /Size 3000005 /Root 1 0 R /Filter /FlateDecode')}\nendobj\n`;
  const file = new PdfFile(bytes(`${text}${table}startxref\n${text.length}\n%%EOF\n`));
  // The list is not believed, and the objects are searched for instead.
  expect(file.repaired).toBe(true);
  expect(file.pages).toHaveLength(1);
});

it('reads past a row of digits without end where an object number should be', () => {
  const data = pdf();
  const head = Buffer.from(data.subarray(0, data.indexOf('xref'))).toString('latin1');
  const file = new PdfFile(bytes(`${head}9 ${'0'.repeat(500000)} obj\n<< >>\nendobj\n`));
  expect(file.repaired).toBe(true);
  expect(file.pages).toHaveLength(2);
});
