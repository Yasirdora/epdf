/** Adding to a page must neither change what the page shows nor be changed by what the page leaves open. */
import { expect, it } from 'vitest';
import { contentStreams } from '../src/content.js';
import { PdfFile } from '../src/file.js';
import { IDENTITY } from '../src/matrix.js';
import { Dict, Name, dictOf } from '../src/objects.js';
import { Update, serialize } from '../src/update.js';
import { bytes, content, pdf, stream } from './helpers/pdf.js';
import { trace } from './helpers/trace.js';

function draw(file: PdfFile, page = 0) {
  const update = new Update(file);
  const form = update.stream({ Subtype: Name.of('Form'), BBox: [0, 0, 10, 10] }, bytes('0 0 m 1 1 l S'));
  update.draw(file.pages[page]!, form, IDENTITY);
  return new PdfFile(update.bytes());
}

/** The page's content as a reader sees it that puts nothing between the streams. */
const glued = (file: PdfFile, page = 0) => contentStreams(file, file.pages[page]!.dict).map((item) => Buffer.from(file.data(item)).toString('latin1')).join('');

it('leaves a page with a Q too many as readers show it, and keeps the form out of what it left behind', () => {
  const own = '1 0 0 RG Q 2 0 0 2 5 5 cm 0 0 m 9 9 l S';
  const [before] = trace(own);
  const file = new PdfFile(pdf({ replace: { 5: stream(own) } }));
  const next = draw(file);
  const [after, form] = trace(content(next));
  expect(after).toEqual(before);
  expect(form).toMatchObject({ op: 'Do', matrix: IDENTITY, color: [0, 0, 0] });
  // The stream itself is not touched: the page points to a mended copy.
  expect(serialize(next.object(5))).toEqual(serialize(file.object(5)));
});

it.each([
  ['a string', 'BT (abc'],
  ['a string that ends in a backslash', 'BT (abc\\'],
  ['a string in brackets', '(a (b'],
  ['a hex string', '<41'],
  ['an array', '[ (a) 12'],
  ['a dictionary', '/OC << /A 1'],
  ['a comment', '0 0 m % and so on'],
  ['an inline picture', 'BI /W 1 /H 1 /BPC 8 /CS /G ID x'],
  ['a text object', 'BT /F1 9 Tf (a) Tj'],
  ['marked content', '/OC /Hidden BDC BT (a) Tj'],
])('draws the form after a page that ends inside %s', (_, own) => {
  const next = draw(new PdfFile(pdf({ replace: { 5: stream(own) } })));
  const forms = trace(content(next)).filter(({ op }) => op === 'Do');
  expect(forms).toEqual([{ op: 'Do', name: 'ePDF1', matrix: IDENTITY, color: [0, 0, 0], inText: false, marked: 0 }]);
});

it('keeps its operators apart from the last one of the page', () => {
  const next = draw(new PdfFile(pdf({ replace: { 5: stream('0 0 m 9 9 l S') } })));
  expect(trace(glued(next)).map(({ op }) => op)).toEqual(['S', 'Do']);
});

it('refuses to draw on a page that opens more states than a reader keeps, or whose content it can\'t read', () => {
  for (const own of [stream('q '.repeat(10001)), stream('q Q', '/Filter /Unknown')]) {
    const file = new PdfFile(pdf({ replace: { 5: own } }));
    expect(new Update(file).canDrawOn(file.pages[0]!)).toBe(false);
    expect(new Update(file).canDrawOn(file.pages[1]!)).toBe(true);
    expect(() => draw(file)).toThrow(/states|Unknown/);
  }
});

it('refuses a file that ends inside a stream, which would take what is added for its own data', () => {
  const data = pdf({ replace: { 5: stream('q Q', '', 300) } });
  const file = new PdfFile(data.subarray(0, data.indexOf('endstream')));
  expect(file.pages).toHaveLength(2);
  expect(() => draw(file)).toThrow(/too damaged/);
});

it('refuses a file without a page tree: no reader would find its pages without a search', () => {
  const file = new PdfFile(pdf({ replace: { 2: 'null' } }));
  expect(file.pages).toHaveLength(2);
  expect(() => draw(file)).toThrow(/too damaged/);
});

it('shows a page that stands twice in the tree twice, and adds to it once', () => {
  const file = new PdfFile(pdf({ replace: { 2: '<< /Type /Pages /Kids [3 0 R 4 0 R 3 0 R] /Count 3 /MediaBox [0 0 200 300] >>' } }));
  expect(file.pages.map(({ ref }) => ref!.num)).toEqual([3, 4, 3]);
  const update = new Update(file);
  const form = update.stream({ Subtype: Name.of('Form'), BBox: [0, 0, 10, 10] }, bytes('n'));
  update.draw(file.pages[0]!, form, IDENTITY);
  update.draw(file.pages[2]!, form, [1, 0, 0, 1, 50, 50]);
  const next = new PdfFile(update.bytes());
  expect(trace(content(next)).map(({ name, matrix }) => [name, matrix[4]])).toEqual([['ePDF1', 0], ['ePDF2', 50]]);
  expect(content(next, 2)).toBe(content(next, 0));
});

it('ends a page tree that leads back into itself', () => {
  const file = new PdfFile(pdf({ replace: { 2: '<< /Type /Pages /Kids [3 0 R 2 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 300] >>' } }));
  expect(file.pages).toHaveLength(2);
});

it('leaves content and resources alone that pages share', () => {
  const tree = '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 300] /Resources 6 0 R >>';
  const page = '<< /Type /Page /Parent 2 0 R /Contents [5 0 R 5 0 R] >>';
  const file = new PdfFile(pdf({ replace: { 2: tree, 3: page, 4: page, 6: '<< /XObject << /Old 5 0 R >> >>' } }));
  const next = draw(file);
  for (const num of [2, 4, 5, 6]) expect(serialize(next.object(num))).toEqual(serialize(file.object(num)));
  expect(content(next, 1)).toBe('q Q\nq Q');
  expect(trace(content(next)).map(({ name }) => name)).toEqual(['ePDF2']);
  expect([...next.pages[0]!.resources!.dict('XObject')!.entries.keys()]).toEqual(['Old', 'ePDF2']);
});

it('copies the numbers of a page exactly, and none with an exponent', () => {
  const page = '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /MediaBox [0 0 595.3039370079 841.8897637795] /UserUnit 0.0000001 >>';
  const next = draw(new PdfFile(pdf({ replace: { 3: page } })));
  const written = Buffer.from(serialize(next.object(3))).toString('latin1');
  expect(written).toContain('[0 0 595.3039370079 841.8897637795]');
  expect(written).toContain('/UserUnit 0.0000001\n');
  expect(Buffer.from(serialize([1e21, -2.5e-7, NaN])).toString('latin1')).toBe('[1000000000000000000000 -0.00000025 0]');
});

it('refuses a page that names an entry twice with different values, where readers disagree which one counts', () => {
  const twice = '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Contents 6 0 R /Rotate 0 /Rotate 0 >>';
  const file = new PdfFile(pdf({ replace: { 3: twice, 4: '<< /Type /Page /Parent 2 0 R /Parent 2 0 R >>', 6: stream('n') } }));
  expect(() => draw(file)).toThrow(/twice/);
  expect(trace(content(draw(file, 1), 1))).toHaveLength(1);
});

it('refuses a file whose object numbers leave no room for new ones', () => {
  const data = Buffer.from(pdf()).toString('latin1').replace('/Size 6 ', '/Size 9007199254740992 ');
  const file = new PdfFile(bytes(data));
  expect(file.repaired).toBe(false);
  expect(() => new Update(file)).toThrow(/object numbers/);
});

it('adds an annotation without touching the content or a list of annotations that pages share', () => {
  const page = '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Annots 6 0 R >>';
  const file = new PdfFile(pdf({ replace: { 3: page, 4: page, 6: '[7 0 R]', 7: '<< /Subtype /Text /Rect [0 0 9 9] >>' } }));
  const update = new Update(file);
  const added = update.annotate(file.pages[0]!, dictOf({ Subtype: Name.of('Stamp'), Rect: [0, 0, 9, 9] }));
  const next = new PdfFile(update.bytes());
  expect(next.pages[0]!.dict.raw('Annots')).toEqual([{ num: 7, gen: 0 }, added]);
  expect((next.resolve(added) as Dict).raw('P')).toEqual(next.pages[0]!.ref);
  expect(next.pages[0]!.dict.raw('Contents')).toEqual(file.pages[0]!.dict.raw('Contents'));
  for (const num of [4, 6, 7]) expect(serialize(next.object(num))).toEqual(serialize(file.object(num)));
});

it('adds to 300 damaged files or refuses with a reason, and never loses the original or a page', () => {
  let seed = 0x5eed1234;
  const random = (limit: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 0x100000000) * limit);
  };
  const originals = [pdf(), pdf({ kind: 'stream', pack: [3, 4] }), pdf({ kind: 'hybrid', pack: [2] })];
  let added = 0;
  for (let i = 0; i < 300; i++) {
    const data = Buffer.from(originals[i % 3]!);
    for (let j = 1 + random(4); j > 0; j--) {
      const at = random(data.length);
      data[at] = data[at]! ^ (1 + random(255));
    }
    let file: PdfFile;
    let result: Uint8Array;
    try {
      file = new PdfFile(data);
      if (!file.pages.length) continue;
      const update = new Update(file);
      update.draw(file.pages[0]!, update.stream({ Subtype: Name.of('Form'), BBox: [0, 0, 10, 10] }, bytes('n')), IDENTITY);
      result = update.bytes();
    } catch (error) {
      expect(error, 'mutation ' + i).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(RangeError);
      expect(error).not.toBeInstanceOf(TypeError);
      continue;
    }
    expect(data.equals(result.subarray(0, data.length)), 'mutation ' + i).toBe(true);
    const next = new PdfFile(result);
    expect(next.repaired, 'mutation ' + i).toBe(false);
    expect(next.pages.length, 'mutation ' + i).toBe(file.pages.length);
    expect(trace(content(next)).filter(({ op, name }) => op === 'Do' && name?.startsWith('ePDF')), 'mutation ' + i).toHaveLength(1);
    for (let page = 1; page < file.pages.length; page++) expect(content(next, page), 'mutation ' + i).toBe(content(file, page));
    added++;
  }
  expect(added).toBeGreaterThan(100);
}, 10000);
