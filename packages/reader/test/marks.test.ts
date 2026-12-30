import { expect, it } from 'vitest';
import { PdfFile } from '../src/file.js';
import { addMarks, measureText, signatureFields, type Ink, type Mark, type Text } from '../src/marks.js';
import { serialize } from '../src/update.js';
import { content, pdf } from './helpers/pdf.js';

const box = { page: 1, x: 10, y: 20, width: 50, height: 15, color: [255, 0, 0] } as const;
const ink: Ink = { ...box, kind: 'ink', pad: [100, 30], lines: [{ width: 2, points: [1, 2, 4, 6] }] };
const text: Text = { ...box, kind: 'text', size: 10, text: 'Äöü €' };

function marked(mark: Mark) {
  const file = new PdfFile(addMarks(new PdfFile(pdf()), [mark]));
  const form = file.pages[1]!.resources!.dict('XObject')!.stream('ePDF1')!;
  return { form, file, drawing: Buffer.from(file.data(form)).toString('latin1') };
}

it('draws ink in pad coordinates on the requested page only', () => {
  const { drawing, file } = marked(ink);
  expect(drawing).toContain('0.5 0 0 -0.5 0 15 cm\n2 w 1 2 m\n4 6 l\nS');
  expect(content(file)).toBe('q Q');
  expect(content(file, 1)).toContain('/ePDF1 Do');
});

it('uses lifted pixels as a soft mask over the chosen colour', () => {
  const alpha = Uint8Array.of(0, 127, 255);
  const { file, form, drawing } = marked({ ...box, kind: 'lifted', pixels: [3, 1], alpha });
  const image = form.dict.dict('Resources')!.dict('XObject')!.stream('I1')!;
  expect(drawing).toContain('/I1 Do');
  expect([...file.data(image)]).toEqual(box.color);
  expect(file.data(image.dict.stream('SMask')!)).toEqual(alpha);
});

it('writes umlauts and the euro sign in WinAnsi', () => {
  const { form, drawing } = marked(text);
  expect(form.dict.dict('Resources')!.dict('Font')!.dict('F1')!.name('Encoding')).toBe('WinAnsiEncoding');
  expect(drawing).toContain('<c4f6fc2080> Tj');
  expect(measureText(text.text, 10)?.width).toBeGreaterThan(0);
});

it('declines to measure or write a missing character', () => {
  expect(measureText('漢', 10)).toBeUndefined();
  expect(() => marked({ ...text, text: '漢' })).toThrow(/漢|U\+6F22/i);
});

it.each([
  ['/Rotate 90', '0 1 -1 0 35 10'],
  ['/CropBox [15 25 180 280]', '1 0 0 1 25 245'],
])('places the mark relative to the visible top left with %s', (entry, matrix) => {
  const file = new PdfFile(pdf({ replace: { 4: `<< /Type /Page /Parent 2 0 R ${entry} >>` } }));
  expect(content(new PdfFile(addMarks(file, [ink])), 1)).toContain(matrix + ' cm');
});

it('hides only the signed widget and preserves the form and note', () => {
  const file = new PdfFile(pdf({ replace: {
    1: '<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>',
    4: '<< /Type /Page /Parent 2 0 R /Annots [7 0 R 8 0 R] >>',
    6: '<< /Fields [7 0 R] /SigFlags 1 >>',
    7: '<< /Subtype /Widget /FT /Sig /Rect [5 260 70 290] /F 4 >>',
    8: '<< /Subtype /Text /Contents (note) /Rect [0 0 10 10] >>',
  } }));
  expect(signatureFields(file)).toHaveLength(1);
  const next = new PdfFile(addMarks(file, [ink]));
  expect(signatureFields(next)).toHaveLength(0);
  expect(next.root!.dict('AcroForm')!.array('Fields')![0]).toEqual(next.object(7));
  expect(next.pages[1]!.dict.array('Annots')).toEqual([next.object(7), next.object(8)]);
  expect(Buffer.from(serialize(next.object(7))).toString()).toContain('/F 6');
  for (const n of [6, 8]) expect(serialize(next.object(n))).toEqual(serialize(file.object(n)));
});

it('produces identical bytes for the same marks and input', () => {
  const file = new PdfFile(pdf());
  expect(addMarks(file, [text, ink])).toEqual(addMarks(file, [text, ink]));
});
