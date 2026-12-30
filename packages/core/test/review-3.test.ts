/**
 * Faults found in the third review, each pinned by the test that proved it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Document } from '../src/document.js';
import { extractAttachment, extractEmbeddedFiles } from '../src/reader.js';
import { encodePdfName, encodePdfTextString } from '../src/encoding/winansi.js';

const latin1 = (u: Uint8Array) => [...u].map((b) => String.fromCharCode(b)).join('');
const fixture = new Uint8Array(
  readFileSync(fileURLToPath(new URL('./fixtures/Ubuntu-R.ttf', import.meta.url))),
);
const bytes = (s: string) => new TextEncoder().encode(s);

describe('attachment names and descriptions', () => {
  it('accepts a file name outside WinAnsi and gives it back', () => {
    const doc = new Document();
    doc.addPage();
    doc.attach('請求書 2026.xml', bytes('<a/>'));
    doc.attach('Rechnung €.xml', bytes('<b/>'));
    const pdf = doc.build();
    expect(new TextDecoder().decode(extractAttachment(pdf, '請求書 2026.xml')!)).toBe('<a/>');
    expect(new TextDecoder().decode(extractAttachment(pdf, 'Rechnung €.xml')!)).toBe('<b/>');
  });

  it('writes a description as a text string, not as WinAnsi bytes', () => {
    // 0x80 is the euro sign in WinAnsi but a bullet in PDFDocEncoding
    const doc = new Document();
    doc.addPage();
    doc.attach('a.txt', bytes('x'), { description: 'Total 5 € — 日本' });
    const pdf = latin1(doc.build());
    expect(pdf).toContain(`/Desc ${encodePdfTextString('Total 5 € — 日本')}`);
    expect(encodePdfTextString('Total 5 €')).toBe('<feff0054006f00740061006c00200035002020ac>');
    expect(encodePdfTextString('plain (ascii)')).toBe('(plain \\(ascii\\))');
  });

  it('keeps the name tree in the byte order of the keys it writes', () => {
    const doc = new Document();
    doc.addPage();
    doc.attach('é.txt', bytes('1'));
    doc.attach('z.txt', bytes('2'));
    doc.attach('a.txt', bytes('3'));
    const pdf = latin1(doc.build());
    const names = /\/EmbeddedFiles << \/Names \[(.*?)\] >>/.exec(pdf)![1]!;
    // ASCII literals sort before the UTF-16 key, whose first byte is 0xFE
    expect(names.indexOf('(a.txt)')).toBeLessThan(names.indexOf('(z.txt)'));
    expect(names.indexOf('(z.txt)')).toBeLessThan(names.indexOf('<feff00e9'));
    expect(extractEmbeddedFiles(doc.build()).map((f) => f.name)).toEqual(['é.txt', 'z.txt', 'a.txt']);
  });

  it('escapes every irregular character of a MIME type in its name', () => {
    expect(encodePdfName('text/xml')).toBe('/text#2Fxml');
    expect(encodePdfName('application/vnd.x+json; charset=utf-8')).toBe('/application#2Fvnd.x+json;#20charset=utf-8');
    const doc = new Document();
    doc.addPage();
    doc.attach('a.json', bytes('{}'), { mime: 'application/ld+json; profile="a/b"' });
    expect(latin1(doc.build())).toContain('/Subtype /application#2Fld+json;#20profile="a#2Fb"');
  });
});

describe('PDF/A-3 file structure', () => {
  function pdfa(): Document {
    const doc = new Document({ pdfa: '3B', title: 'A' });
    const font = doc.embedFont(fixture);
    doc.addPage().text('Archive', 72, 72, { font });
    return doc;
  }

  it('writes a file identifier in the trailer, the same for the same file', () => {
    const a = latin1(pdfa().build());
    const id = /trailer\n<< .*\/ID \[<([0-9A-F]{32})> <([0-9A-F]{32})>\] >>/.exec(a);
    expect(id).not.toBeNull();
    expect(id![1]).toBe(id![2]);
    expect(latin1(pdfa().build())).toBe(a);
    const other = pdfa();
    other.addPage();
    expect(/\/ID \[<([0-9A-F]{32})>/.exec(latin1(other.build()))![1]).not.toBe(id![1]);
  });

  it('gives every attachment a MIME type and a relationship', () => {
    const doc = pdfa();
    doc.attach('data.bin', new Uint8Array([1, 2, 3]));
    const pdf = latin1(doc.build());
    expect(pdf).toContain('/AFRelationship /Unspecified');
    expect(pdf).toContain('/Type /EmbeddedFile /Subtype /application#2Foctet-stream');
  });
});

describe('XMP metadata', () => {
  it('stays well-formed when a title holds a control character', () => {
    const doc = new Document({ title: 'Report\u0000 \u000b2026 <draft>' });
    doc.addPage();
    const pdf = latin1(doc.build());
    const xmp = pdf.slice(pdf.indexOf('<x:xmpmeta'), pdf.indexOf('</x:xmpmeta>'));
    expect(xmp).toContain('Report 2026 &lt;draft&gt;');
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(xmp)).toBe(false);
  });
});
