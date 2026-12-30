import { expect, it } from 'vitest';
import { NotPdf, PdfFile } from '../src/file.js';
import { bytes, content, pdf, stream } from './helpers/pdf.js';

it.each(['table', 'stream', 'hybrid'] as const)('uses the %s index without scanning for objects', (kind) => {
  const file = new PdfFile(pdf({ kind, pack: kind === 'table' ? [] : [4, 3] }));
  expect(file.repaired).toBe(false);
  expect(file.xrefIsStream).toBe(kind === 'stream');
  expect(file.pages.map((p) => p.ref?.num)).toEqual([3, 4]);
  expect(content(file)).toBe('q Q');
});

it('uses newer entries first and inherits the catalog through Prev', () => {
  const original = pdf();
  const prev = original.indexOf('xref');
  const change = '3 0 obj\n<< /Type /Page /Rotate 90 >>\nendobj\n';
  const tail = `xref\n3 1\n${String(original.length).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 6 /Prev ${prev} >>\nstartxref\n${original.length + change.length}\n%%EOF`;
  const file = new PdfFile(Buffer.concat([original, bytes(change + tail)]));
  expect(file.repaired).toBe(false);
  expect(file.pages.map((p) => p.rotate)).toEqual([90, 0]);
});

it('visits a looping Prev only once', () => {
  const file = new PdfFile(pdf({ loop: true }));
  expect(file.repaired).toBe(false);
  expect(file.pages).toHaveLength(2);
});

it('counts offsets from the header after leading junk', () => {
  const file = new PdfFile(Buffer.concat([bytes('mail\n'), pdf()]));
  expect(file.shift).toBe(5);
  expect(file.repaired).toBe(false);
  expect(content(file)).toBe('q Q');
});

it('repairs a wrong startxref including packed pages', () => {
  const data = pdf({ kind: 'stream', pack: [3, 4] });
  const file = new PdfFile(bytes(data.toString('latin1').replace(/startxref\n\d+/, 'startxref\n1')));
  expect(file.repaired).toBe(true);
  expect(file.pages).toHaveLength(2);
  expect(content(file)).toBe('q Q');
});

it('reads the next object after a missing endobj', () => {
  expect(new PdfFile(pdf({ missingEnd: 3 })).pages).toHaveLength(2);
});

it.each([1, 999])('finds endstream despite Length %i', (length) => {
  expect(content(new PdfFile(pdf({ replace: { 5: stream('q Q', '', length) } })))).toBe('q Q');
});

it('follows Kids despite cycles, missing types and a false count', () => {
  const file = new PdfFile(pdf({ replace: { 2: '<< /Kids [2 0 R 3 0 R] /Count 999 >>', 3: '<< /Contents 5 0 R >>' } }));
  expect(file.pages).toHaveLength(1);
  expect(content(file)).toBe('q Q');
});

it('inherits the media box, resources and rotation', () => {
  const tree = '<< /Kids [3 0 R] /MediaBox [10 20 50 80] /Rotate -90 /Resources << /ProcSet [/PDF] >> >>';
  const page = new PdfFile(pdf({ replace: { 2: tree } })).pages[0]!;
  expect(page.box).toEqual([10, 20, 50, 80]);
  expect(page.rotate).toBe(270);
  expect(page.resources?.has('ProcSet')).toBe(true);
});

it('recovers what remains of a stream cut off before the table', () => {
  const data = pdf();
  const file = new PdfFile(data.subarray(0, data.indexOf('q Q') + 1));
  expect(file.repaired).toBe(true);
  expect(content(file)).toBe('q');
});

it('rejects empty input', () => {
  expect(() => new PdfFile(bytes(''))).toThrow(NotPdf);
});

it('returns no pages for an empty tree', () => {
  const file = new PdfFile(pdf({ replace: { 2: '<< /Kids [] /Count 0 >>', 3: 'null', 4: 'null' } }));
  expect(file.pages).toHaveLength(0);
});

it('discards a supplemental index whose entries consume no bytes', () => {
  const data = pdf({ kind: 'hybrid' });
  const file = new PdfFile(bytes(data.toString('latin1').replace('[1 2 1]', '[0 0 0]')));
  expect(file.repaired).toBe(true);
  expect(content(file)).toBe('q Q');
});
