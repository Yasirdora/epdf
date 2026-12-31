import { expect, it } from 'vitest';
import { PdfFile } from '../src/file.js';
import { IDENTITY } from '../src/matrix.js';
import { Name } from '../src/objects.js';
import { Update } from '../src/update.js';
import { bytes, content, pdf, stream } from './helpers/pdf.js';

function draw(file: PdfFile) {
  const update = new Update(file);
  const form = update.stream({ Subtype: Name.of('Form'), BBox: [0, 0, 10, 10] }, bytes('0 0 m 1 1 l S'));
  update.draw(file.pages[0]!, form, IDENTITY);
  return update.bytes();
}

it.each(['table', 'stream'] as const)('appends a %s revision drawing on the first page only', (kind) => {
  const data = pdf({ kind });
  const original = Buffer.from(data);
  const file = new PdfFile(data);
  const result = draw(file);
  expect(original.equals(result.subarray(0, original.length))).toBe(true);
  const next = new PdfFile(result);
  expect(next.repaired).toBe(false);
  expect(next.xrefIsStream).toBe(kind === 'stream');
  expect(next.trailer.number('Prev')).toBe(file.lastXref);
  expect(content(next)).toMatch(/q Q\n\s*Q/);
  expect(content(next)).toContain('/ePDF1 Do');
  expect(content(next, 1)).toBe('');
  expect(next.pages[1]!.resources?.has('XObject')).toBe(false);
  const form = next.pages[0]!.resources!.dict('XObject')!.stream('ePDF1')!;
  expect(bytes('0 0 m 1 1 l S').equals(next.data(form))).toBe(true);
});

it('closes unmatched saves but ignores q in strings and inline images', () => {
  const file = new PdfFile(pdf({ replace: { 5: stream('q q (q) Tj BI ID q EI Q') } }));
  expect(content(new PdfFile(draw(file)))).toMatch(/EI Q\n\s*Q Q\s+q 1 0/);
});

it('preserves earlier drawings through two consecutive updates', () => {
  const once = draw(new PdfFile(pdf({ kind: 'stream', pack: [3] })));
  const twice = draw(new PdfFile(once));
  expect(Buffer.from(once).equals(twice.subarray(0, once.length))).toBe(true);
  const file = new PdfFile(twice);
  expect(file.repaired).toBe(false);
  expect(content(file).match(/\/ePDF\d Do/g)).toEqual(['/ePDF1 Do', '/ePDF2 Do']);
  expect(file.pages[0]!.resources!.dict('XObject')!.entries.size).toBe(2);
});

it('retains an indirect XObject dictionary when adding a form', () => {
  const tree = '<< /Kids [3 0 R] /Resources << /XObject 6 0 R >> >>';
  const file = new PdfFile(pdf({ replace: { 2: tree, 6: '<< /Old 7 0 R >>', 7: stream('q Q') } }));
  const forms = new PdfFile(draw(file)).pages[0]!.resources!.dict('XObject')!;
  expect(forms.stream('Old')).toBeDefined();
  expect(forms.stream('ePDF2')).toBeDefined();
});

it('indexes the original objects again after a repair', () => {
  const data = pdf();
  const file = new PdfFile(data.subarray(0, data.indexOf('xref')));
  const next = new PdfFile(draw(file));
  expect(next.repaired).toBe(false);
  expect(content(next)).toContain('/ePDF1 Do');
});

it('refuses updates to encrypted files even when they open without a password', () => {
  // Revision 3 fixture from reader-recovery.
  const encrypt = '<< /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <566fa873ee33c797cd3b904fdadf814afa34df9a38f6ed41b984e2c6da2aa6f500> /U <b701bcc53ee210280e3a1e62bd9d74b3> >>';
  const id = '(07bd6b26c979b15e9c5f5eeb09ba79bb)';
  const file = new PdfFile(pdf({ trailer: `/Encrypt 6 0 R /ID [${id} ${id}]`, replace: { 6: encrypt } }));
  expect(() => new Update(file)).toThrow(/encrypted/);
});
