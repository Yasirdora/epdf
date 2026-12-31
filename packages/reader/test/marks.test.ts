import { expect, it } from 'vitest';
import { PdfFile } from '../src/file.js';
import { addMarks, certification, hasDigitalSignature, measureText, signatureFields, type Ink, type Mark, type Text } from '../src/marks.js';
import { apply, pageMatrix, toMatrix } from '../src/matrix.js';
import { Dict } from '../src/objects.js';
import { serialize } from '../src/update.js';
import { draw } from './helpers/canvas.js';
import { content, pdf, stream } from './helpers/pdf.js';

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

// ---- marks and what lies above the page

const fieldPage = (annotation: string, page = '') => pdf({ replace: {
  4: `<< /Type /Page /Parent 2 0 R ${page} /Annots [6 0 R] >>`,
  6: annotation,
  7: stream('0 0 1 rg 0 0 60 30 re f', '/Subtype /Form /BBox [0 0 60 30]'),
} });
const textField = '<< /Subtype /Widget /FT /Tx /Rect [5 260 70 290] /AP << /N 7 0 R >> >>';
const stampsOf = (file: PdfFile, page = 1) => (file.pages[page]!.dict.array('Annots') ?? []).filter((item): item is Dict => item instanceof Dict && item.name('Subtype') === 'Stamp');

it('puts a mark that lies on a form field above it, as a locked stamp', async () => {
  const data = fieldPage(textField);
  const next = new PdfFile(addMarks(new PdfFile(data), [ink]));
  const [stamp] = stampsOf(next);
  expect(next.pages[1]!.dict.array('Annots')).toEqual([next.object(6), stamp]);
  expect(stamp).toBeDefined();
  expect(stamp!.number('F')).toBe(4 + 64 + 128 + 512);
  expect(stamp!.string('Contents')!.latin1).toBe('Signature');
  expect(stamp!.numbers('Rect')).toEqual([9, 264, 61, 281]);
  // Apple's reader draws the form of an annotation in black when it brings no resources, even if it needs none.
  expect(stamp!.dict('AP')!.stream('N')!.dict.dict('Resources')).toBeDefined();
  expect(next.pages[1]!.dict.has('Contents')).toBe(false);
  // This reader draws the field first and the ink on top of it.
  const { drawn, missing } = await draw(next, 1);
  const field = drawn.findIndex(({ op, fill }) => op === 'fill' && fill === '#0000ff');
  const mark = drawn.findIndex(({ op, stroke }) => op === 'stroke' && stroke === '#ff0000');
  expect(field).toBeGreaterThanOrEqual(0);
  expect(mark).toBeGreaterThan(field);
  expect(missing).toEqual([]);
});

it.each([
  ['a link', '<< /Subtype /Link /Rect [5 260 70 290] >>'],
  ['a hidden field', '<< /Subtype /Widget /FT /Tx /Rect [5 260 70 290] /F 2 >>'],
  ['a field elsewhere', '<< /Subtype /Widget /FT /Tx /Rect [100 100 150 120] >>'],
])('keeps a mark in the content of the page when only %s is there', (_, annotation) => {
  const next = new PdfFile(addMarks(new PdfFile(fieldPage(annotation)), [ink]));
  expect(stampsOf(next)).toEqual([]);
  expect(content(next, 1)).toContain('/ePDF1 Do');
});

it.each(['', '/Rotate 90', '/Rotate 180', '/Rotate 270 /UserUnit 2', '/CropBox [15 25 180 280]', '/Rotate 90 /CropBox [15 25 180 280]'])(
  'gives a stamp the place of the mark on a page with "%s"', (entries) => {
    const whole = '<< /Subtype /Square /Rect [0 0 200 300] >>';
    const next = new PdfFile(addMarks(new PdfFile(fieldPage(whole, entries)), [ink]));
    const page = next.pages[1]!;
    const [stamp] = stampsOf(next);
    const form = stamp!.dict('AP')!.stream('N')!;
    expect(form.dict.numbers('BBox')).toEqual([-1, -1, 51, 16]);
    // As the page is seen, the rectangle is the mark's box and the pen's half width around it,
    const [x0, y0, x1, y1] = stamp!.numbers('Rect') as [number, number, number, number];
    const corners = [apply(pageMatrix(page), x0, y0), apply(pageMatrix(page), x1, y1)];
    expect([Math.min(corners[0]![0], corners[1]![0]), Math.min(corners[0]![1], corners[1]![1])].map(Math.round)).toEqual([9, 19]);
    expect([Math.max(corners[0]![0], corners[1]![0]), Math.max(corners[0]![1], corners[1]![1])].map(Math.round)).toEqual([61, 36]);
    // and the form's own matrix puts the box's top left corner where the person put it.
    const onPage = apply(toMatrix(form.dict.numbers('Matrix')), 0, 15);
    expect(apply(pageMatrix(page), ...onPage).map(Math.round)).toEqual([10, 20]);
  });

it('hides the signature field under a mark and keeps the mark in the content', () => {
  const next = new PdfFile(addMarks(new PdfFile(fieldPage('<< /Subtype /Widget /FT /Sig /Rect [5 260 70 290] /F 4 >>')), [ink]));
  expect((next.pages[1]!.dict.array('Annots')![0] as Dict).number('F')).toBe(6);
  expect(stampsOf(next)).toEqual([]);
  expect(content(next, 1)).toContain('/ePDF1 Do');
});

// ---- files that are signed digitally

const signedFile = (perms = '', level = '') => pdf({ replace: {
  1: `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> ${perms} >>`,
  4: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Annots [6 0 R] >>',
  6: '<< /Subtype /Widget /FT /Sig /Rect [0 0 0 0] /V 7 0 R >>',
  7: `<< /Type /Sig /Filter /Adobe.PPKLite /Contents <00> /ByteRange [0 1 2 3] /Reference [<< /TransformMethod /DocMDP /TransformParams << ${level} >> >>] >>`,
} });

it('knows a signed file without SigFlags, and what a certified one allows', () => {
  expect(hasDigitalSignature(new PdfFile(pdf()))).toBe(false);
  expect(certification(new PdfFile(pdf()))).toBeUndefined();
  expect(hasDigitalSignature(new PdfFile(signedFile()))).toBe(true);
  expect(certification(new PdfFile(signedFile()))).toBeUndefined();
  expect(certification(new PdfFile(signedFile('/Perms << /DocMDP 7 0 R >>')))).toBe(2);
  expect(certification(new PdfFile(signedFile('/Perms << /DocMDP 7 0 R >>', '/P 1')))).toBe(1);
  expect(certification(new PdfFile(signedFile('/Perms << /DocMDP 7 0 R >>', '/P 3')))).toBe(3);
});

it('adds to a signed file only above its pages, where a signature allows for it', () => {
  const file = new PdfFile(signedFile());
  const next = new PdfFile(addMarks(file, [ink]));
  expect(stampsOf(next)).toHaveLength(1);
  expect(serialize(next.pages[1]!.dict.raw('Contents')!)).toEqual(serialize(file.pages[1]!.dict.raw('Contents')!));
});

it.each(['/P 1', '/P 2', ''])('refuses a file certified with "%s" unless it is told to break the certificate', (level) => {
  const file = new PdfFile(signedFile('/Perms << /DocMDP 7 0 R >>', level));
  expect(() => addMarks(file, [ink])).toThrow(/certified/);
  expect(stampsOf(new PdfFile(addMarks(file, [ink], { breakCertification: true })))).toHaveLength(1);
});

it('adds a stamp to a file whose certificate allows annotations', () => {
  const file = new PdfFile(signedFile('/Perms << /DocMDP 7 0 R >>', '/P 3'));
  expect(stampsOf(new PdfFile(addMarks(file, [ink])))).toHaveLength(1);
});

it('adds a stamp to a page whose content it can\'t read, where drawing after it would be a guess', () => {
  const file = new PdfFile(pdf({ replace: { 4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>', 6: stream('q Q', '/Filter /Unknown') } }));
  const next = new PdfFile(addMarks(file, [ink]));
  expect(stampsOf(next)).toHaveLength(1);
  expect(serialize(next.pages[1]!.dict.raw('Contents')!)).toEqual(serialize(file.pages[1]!.dict.raw('Contents')!));
});

it('leaves the empty signature fields of a signed file as they are', () => {
  const file = new PdfFile(pdf({ replace: {
    1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R 8 0 R] >> >>',
    4: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Annots [8 0 R] >>',
    6: '<< /Subtype /Widget /FT /Sig /Rect [0 0 0 0] /V 7 0 R >>',
    7: '<< /Type /Sig /Filter /Adobe.PPKLite /Contents <00> /ByteRange [0 1 2 3] >>',
    8: '<< /Subtype /Widget /FT /Sig /Rect [5 260 70 290] /F 4 >>',
  } }));
  const next = new PdfFile(addMarks(file, [ink]));
  expect((next.object(8) as Dict).number('F')).toBe(4);
  expect(stampsOf(next)).toHaveLength(1);
});
