/** A page is drawn right, or `missing` says what is not: nothing may be left out or guessed in silence. */
import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { long, mapping, sfnt, word, zeros } from './fonts/fixtures.js';
import { draw } from './helpers/canvas.js';
import { pdf, stream } from './helpers/pdf.js';

const page = (content: string, resources = '', more: Record<number, string> = {}) => pdf({ replace: {
  3: `<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << ${resources} >> >>`,
  5: stream(content),
  ...more,
} });
const square = '0 0 10 10 re f';
const fills = async (data: Uint8Array) => (await draw(data)).drawn.filter(({ op }) => op === 'fill');

// ---- operators

it('keeps its colours when a page uses d1, which only means something in a glyph', async () => {
  const [fill] = await fills(page(`10 0 0 0 10 10 d1 1 0 0 rg ${square}`));
  expect(fill!.fill).toBe('#ff0000');
});

it('leaves out and reports an operator with too few operands, and does not guess them', async () => {
  const { drawn, missing } = await draw(page(`1 0 0 1 cm ${square}`));
  expect(missing).toEqual(['the operator cm has too few operands']);
  expect(drawn.find(({ op }) => op === 'fill')!.transform).toEqual([1, 0, 0, -1, 0, 300]);
});

it('gives an operator the last operands when there are too many', async () => {
  const [fill] = await fills(page(`9 9 1 0 0 rg ${square}`));
  expect(fill!.fill).toBe('#ff0000');
});

it('reports operators that are not part of PDF, except where the content expects them', async () => {
  expect((await draw(page(`0 0 m 5 5 lx ${square}`))).missing).toEqual(['the content has operators that are not part of PDF']);
  expect((await draw(page(`BX 1 2 future EX ${square}`))).missing).toEqual([]);
});

it('reports a graphics state that is not there', async () => {
  expect((await draw(page(`/Soft gs ${square}`))).missing).toEqual(['gs: a graphics state is missing']);
});

it('takes a blend mode only from the list of blend modes', async () => {
  const [fill] = await fills(page(`/G gs ${square}`, '/ExtGState << /G << /BM /constructor >> >>'));
  expect(fill!.blend).toBe('source-over');
});

it('tells when a page names its content twice: another reader may show the other one', async () => {
  const data = pdf({ replace: { 3: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Contents 6 0 R >>', 6: stream(square) } });
  expect((await draw(data)).missing).toEqual(['the page names an entry twice with different values; other readers may show the other one']);
});

// ---- letters

const text = (font: string, shown: string, more: Record<number, string> = {}) => page(`BT /F1 10 Tf ${shown} Tj ET`, '/Font << /F1 6 0 R >>', { 6: font, ...more });

it('draws a font that is not in the file with the letters its encoding names', async () => {
  const { drawn, missing, text: heard } = await draw(text('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '(Sum 10)'));
  expect(drawn.filter(({ op }) => op === 'fillText').map(({ text: sign }) => sign).join('')).toBe('Sum10');
  expect(heard).toBe('Sum 10');
  expect(missing).toEqual([]);
});

it('reports a code that names no sign in a font that is not in the file', async () => {
  const font = '<< /Type /Font /Subtype /TrueType /BaseFont /Foo /FirstChar 128 /LastChar 128 /Widths [500] >>';
  expect((await draw(text(font, '(\\200)'))).missing).toEqual(["the font Foo isn't in the file, and the file doesn't say which signs it means"]);
});

it('reports ordinary letters drawn for a font of signs that is not in the file', async () => {
  const font = '<< /Type /Font /Subtype /TrueType /BaseFont /Webdings /FirstChar 97 /LastChar 97 /Widths [500] /FontDescriptor << /Flags 4 >> >>';
  expect((await draw(text(font, '(a)'))).missing).toEqual(["the font Webdings isn't in the file and has signs of its own; ordinary letters are drawn for them"]);
});

it('reports that the signs of a composite font that is not in the file are a guess', async () => {
  const font = '<< /Type /Font /Subtype /Type0 /BaseFont /Foo /Encoding /Identity-H /DescendantFonts [<< /Subtype /CIDFontType2 /BaseFont /Foo >>] /ToUnicode 7 0 R >>';
  const map = stream('1 begincodespacerange <0000> <ffff> endcodespacerange 1 beginbfchar <0041> <0031> endbfchar');
  const { drawn, missing } = await draw(text(font, '<0041>', { 7: map }));
  expect(drawn.filter(({ op }) => op === 'fillText').map(({ text: sign }) => sign)).toEqual(['1']);
  expect(missing).toEqual(["the font Foo isn't in the file; its signs are drawn as the text the file gives for them"]);
});

it('reports a Type 3 sign that has no drawing', async () => {
  const font = '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /CharProcs << /a 7 0 R >> /Encoding << /Differences [97 /a /b] >> /FirstChar 97 /LastChar 98 /Widths [1 1] >>';
  const { drawn, missing } = await draw(text(font, '(ab)', { 7: stream('1 0 d0 0 0 1 1 re f') }));
  expect(drawn.filter(({ op }) => op === 'fill')).toHaveLength(1);
  expect(missing).toEqual(['the font without a name has no drawing for one of its signs']);
});

/** A TrueType font with one triangle and no table that says which code it belongs to. */
function triangleFont(advance?: number): string {
  const glyph = [0, 1, ...zeros(8), ...word(2), 0, 1, 255, 73, 2, ...[10, 30, -30].flatMap(word), ...[0, 0, 30].flatMap(word)];
  const data = sfnt('\x00\x01\0\0', {
    head: [...zeros(18), ...word(2048), ...zeros(30), ...word(0)],
    maxp: [...long(65536), ...word(2)],
    glyf: glyph.length % 2 ? [...glyph, 0] : glyph,
    loca: [...word(0), ...word(0), ...word((glyph.length + 1) >> 1)],
    ...(advance === undefined ? {} : { hhea: [...zeros(34), ...word(2)], hmtx: [advance, 0, advance, 0].flatMap(word), cmap: mapping([1, 0, [...word(0), ...word(262), ...word(0), 0, 1, ...zeros(254)]]) }),
  });
  return stream(String.fromCharCode(...data));
}

it('reports a code that leads to no sign of the font in the file', async () => {
  const font = '<< /Type /Font /Subtype /TrueType /BaseFont /Own /FirstChar 65 /LastChar 65 /Widths [500] /FontDescriptor << /Flags 32 /FontFile2 7 0 R >> >>';
  expect((await draw(text(font, '(A)', { 7: triangleFont() }))).missing).toContain('the font Own has no sign for a code the page uses');
});

// ---- form fields and annotations

const field = (widget: string, picture: string, more: Record<number, string> = {}) => pdf({ replace: {
  3: '<< /Type /Page /Parent 2 0 R /Annots [6 0 R] >>',
  6: `<< /Subtype /Widget /Rect [10 10 110 30] ${widget} >>`,
  7: stream(picture, '/Subtype /Form /BBox [0 0 100 20] /Resources << /Font << /Helv << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> >> >>'),
  ...more,
} });
const amount = (shown: string) => `/Tx BMC BT /Helv 10 Tf (${shown}) Tj ET EMC`;

it.each([
  ['shows its value', '/FT /Tx /V (1000 EUR) /AP << /N 7 0 R >>', amount('1000 EUR'), []],
  ['shows the part of its value that fits', '/FT /Tx /V (1000 EUR and no more) /AP << /N 7 0 R >>', amount('1000 EUR and'), []],
  ['shows another text than its value', '/FT /Tx /V (1000 EUR) /AP << /N 7 0 R >>', amount('100 EUR'), ['a field shows another text than the value it holds']],
  ['shows nothing of its value', '/FT /Tx /V (1000 EUR) /AP << /N 7 0 R >>', '/Tx BMC EMC', ['a filled field is shown empty']],
  ['is a password', '/FT /Tx /Ff 8192 /V (secret) /AP << /N 7 0 R >>', amount('******'), []],
  ['is written by a script of the form', '/FT /Tx /V (1000) /AA << /F << /S /JavaScript >> >> /AP << /N 7 0 R >>', amount('1,000.00'), []],
  ['is empty', '/FT /Tx /AP << /N 7 0 R >>', '/Tx BMC EMC', []],
  ['is a choice under another name', '/FT /Ch /V (de) /AP << /N 7 0 R >>', amount('Germany'), []],
  ['is a choice that is not shown', '/FT /Ch /V (de) /AP << /N 7 0 R >>', '/Tx BMC EMC', ['a filled field is shown empty']],
])('tells when the picture of a text field and its value disagree: a field that %s', async (_, widget, picture, expected) => {
  expect((await draw(field(widget, picture))).missing).toEqual(expected);
});

it.each([
  ['/V /Yes /AS /Yes', []],
  ['/V /Off /AS /Off', []],
  ['/V /Yes /AS /Off', ['a box of the form is drawn in another state than its value says']],
  ['/V /Off /AS /Yes', ['a box of the form is drawn in another state than its value says']],
  ['/V /Other /AS /Off', []],
])('tells when a check box with %s is not drawn as its value says', async (state, expected) => {
  const widget = `/FT /Btn ${state} /AP << /N << /Yes 7 0 R /Off 7 0 R >> >>`;
  expect((await draw(field(widget, 'n'))).missing).toEqual(expected);
});

it.each([
  ['/FT /Tx /V (1000)', true],
  ['/FT /Tx /V (1000) /AA << /F << /S /JavaScript >> >>', true],
  ['/FT /Ch /V (Germany)', true],
  ['/FT /Ch /V [(Germany) (France)]', true],
  ['/FT /Btn /V /Yes', true],
  ['/FT /Btn /V /Off', false],
  ['/FT /Btn /Ff 65536', false],
  ['/FT /Tx /V ( )', false],
  ['/FT /Ch', false],
])('tells of a filled field without a picture: %s', async (widget, told) => {
  expect((await draw(field(widget, ''))).missing).toEqual(told ? ['a filled field has no picture of its own'] : []);
});

it('reports an annotation whose picture has no size', async () => {
  const data = field('/Subtype /Stamp /AP << /N 8 0 R >>', '', { 6: '<< /Subtype /Stamp /Rect [10 10 110 30] /AP << /N 8 0 R >> >>', 8: stream(square, '/Subtype /Form') });
  expect((await draw(data)).missing).toEqual(['the picture of an annotation has no size']);
});

// ---- what a failed operator leaves behind

it('draws text in a plain font when its font is missing, not in the font before or not at all', async () => {
  const symbols = '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>';
  const { drawn, missing } = await draw(text(symbols, '(a) Tj /Gone 10 Tf (Pay 10)'));
  expect(drawn.filter(({ op }) => op === 'fillText').map(({ text: sign }) => sign).join('')).toBe('αPay10');
  expect(missing).toEqual(['Tf: a font is missing']);
});

it('does not hold back the clip of a path whose painting fails', async () => {
  const tiles = stream('0 0 1 1 re f', '/PatternType 1 /PaintType 1 /TilingType 1 /XStep 1 /YStep 1');
  const content = '/Pattern cs /P scn 0 0 50 50 re W f 0 0 0 rg 60 60 m 70 60 l 70 70 l f';
  const { drawn, missing } = await draw(page(content, '/Pattern << /P 7 0 R >>', { 7: tiles }));
  expect(missing).toEqual(['f: a pattern has no size']);
  expect(drawn.filter(({ op }) => op === 'clip' || op === 'fill').map(({ op, segments }) => [op, segments])).toEqual([['clip', 4], ['fill', 3]]);
});

it('refuses a way to draw text that PDF does not know, and goes on drawing it', async () => {
  const helvetica = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  const { drawn, missing } = await draw(text(helvetica, '(a) Tj 2.5 Tr (b)'));
  expect(drawn.filter(({ op }) => op === 'fillText').map(({ text: sign }) => sign)).toEqual(['a', 'b']);
  expect(missing).toEqual(['Tr: an unknown way to draw text']);
});

it('follows the references in a colour space that a picture inside the content names', async () => {
  const content = 'q 10 0 0 10 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /C0 ID \x00 EI Q';
  const { drawn, missing } = await draw(page(content, '/ColorSpace << /C0 [/Indexed /DeviceRGB 0 7 0 R] >>', { 7: stream('\xff\x00\x00') }));
  expect(missing).toEqual([]);
  expect(drawn.filter(({ op }) => op === 'drawImage')).toHaveLength(1);
});

it('reports content that was cut off, and draws what came before', async () => {
  const packed = deflateSync(Buffer.from(`${square} `.repeat(400) + 'BT (the last line) Tj ET'), { level: 9 });
  const cut = packed.subarray(0, packed.length - 12).toString('latin1');
  const { drawn, missing } = await draw(page('', '', { 5: stream(cut, '/Filter /FlateDecode') }));
  expect(drawn.some(({ op }) => op === 'fill')).toBe(true);
  expect(missing).toContain('a part of the content is damaged; what comes after the damage is missing');
});

// ---- letters of other fonts

const plain = (more: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /Foo /Encoding /WinAnsiEncoding ${more} >>`;

it('outlines letters whose size is negative as thick as others', async () => {
  const widths = async (size: number) => (await draw(page(`2 Tr 2 w BT /F1 ${size} Tf (A) Tj ET`, '/Font << /F1 6 0 R >>', { 6: plain('') }))).drawn.filter(({ op }) => op === 'strokeText').map(({ lineWidth }) => lineWidth);
  expect(await widths(-10)).toEqual([20]);
  expect(await widths(10)).toEqual([20]);
});

it('never outlines letters thinner than a pixel', async () => {
  const { drawn } = await draw(page('1 Tr 0 w BT /F1 10 Tf (A) Tj ET', '/Font << /F1 6 0 R >>', { 6: plain('') }));
  expect(drawn.find(({ op }) => op === 'strokeText')!.lineWidth).toBeCloseTo(10);
});

it('widens a letter a little to the width of the file, and puts it in the middle of a much wider place', async () => {
  // The canvas of the tests says that a letter is half as wide as the font is high.
  const placed = async (width: number) => (await draw(text(plain(`/FirstChar 65 /LastChar 65 /Widths [${width}]`), '(A)'))).drawn.find(({ op }) => op === 'fillText')!.transform;
  const [little, much, less] = [await placed(600), await placed(1000), await placed(250)];
  expect([little, much, less].map(([scale]) => Math.round(scale! * 1000))).toEqual([120, 130, 50]);
  expect([little, much, less].map(([, , , , x]) => Math.round(x! * 1000))).toEqual([0, 1750, 0]);
});

it('takes the widths of a font in the file from the font when the file leaves them out', async () => {
  const own = (more: string) => `<< /Type /Font /Subtype /TrueType /BaseFont /Own ${more} /FontDescriptor << /Flags 4 /FontFile2 7 0 R >> >>`;
  const font = triangleFont(700);
  const steps = async (more: string) => {
    const { drawn } = await draw(text(own(more), '(\\001\\001)', { 7: font }));
    const at = drawn.filter(({ op }) => op === 'fill').map(({ transform }) => transform[4]!);
    return at[1]! - at[0]!;
  };
  expect(await steps('')).toBeCloseTo((700 / 2048) * 10);
  expect(await steps('/FirstChar 1 /LastChar 1 /Widths [500]')).toBeCloseTo(5);
});

it.each([
  ['the name in its own encoding', '/#CB#CE#CC#E5', '\\xc4\\xbf\\xc2\\xbc', '目录', 'gbk'],
  ['a Latin name', '/SimSun', '\\xc4\\xbf \\xc2\\xbcA', '目 录A', 'gbk'],
  ['Japanese', '/MS-Mincho', '\\x93\\xfa\\x96\\x7b', '日本', 'shift_jis'],
])('reads the two-byte codes of an old font of East Asia that is not in the file: %s', async (_, name, shown, expected, encoding) => {
  const font = `<< /Type /Font /Subtype /TrueType /BaseFont ${name} /Encoding /WinAnsiEncoding /FirstChar 0 /LastChar 255 /Widths [${'500 '.repeat(256)}] /FontDescriptor << /Flags 4 >> >>`;
  const { drawn, missing, text: heard } = await draw(text(font, `(${shown.replace(/\\x(..)/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)))})`));
  expect(heard).toBe(expected);
  expect(drawn.filter(({ op }) => op === 'fillText').map(({ text: sign }) => sign).join('')).toBe(expected.replace(' ', ''));
  expect(missing).toHaveLength(1);
  expect(missing[0]).toContain(`its codes are read as ${encoding}`);
  if (name.includes('#')) expect(missing[0]).toContain('the font 宋体 ');
});

// ---- patterns and pictures

it('draws the cells of a pattern one by one when they are larger than a tile can be', async () => {
  const cell = (step: number) => stream('1 0 0 rg 0 0 50 50 re f', `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 50 50] /XStep ${step} /YStep ${step}`);
  const reds = async (step: number) => (await draw(page('/Pattern cs /P scn 0 0 200 300 re f', '/Pattern << /P 7 0 R >>', { 7: cell(step) }))).drawn.filter(({ op, fill }) => op === 'fill' && fill === '#ff0000');
  // As a tile the cell would be shrunk to 3000 pixels for 90000 and blurred when it is stretched again.
  expect((await reds(90000)).map(({ transform }) => transform)).toEqual([[1, 0, 0, -1, 0, 300]]);
  expect(await reds(100)).toHaveLength(1);
});

const picture = (entries: string, data: string) => page('q 10 0 0 10 0 0 cm /I Do Q', '/XObject << /I 7 0 R >>', { 7: stream(data, `/Type /XObject /Subtype /Image ${entries}`) });

it.each([
  ['is whole', 12, []],
  ['lacks two bytes, as when a line break was taken for its end', 10, []],
  ['lacks a row', 8, ['a picture is damaged; a part of it is missing']],
])('tells when the data of a picture is too short: one that %s', async (_, length, expected) => {
  expect((await draw(picture('/Width 4 /Height 3 /BitsPerComponent 8 /ColorSpace /DeviceGray', 'x'.repeat(length)))).missing).toEqual(expected);
});
