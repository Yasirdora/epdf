import { PdfFile } from '../../src/file.js';
import { contentStreams } from '../../src/content.js';

export const bytes = (text: string) => Buffer.from(text, 'latin1');
export const stream = (data: string, entries = '', length = data.length) =>
  `<< /Length ${length} ${entries} >>\nstream\n${data}\nendstream`;

export const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 300] /Resources << >> >>',
  '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
  '<< /Type /Page /Parent 2 0 R >>',
  stream('q Q'),
];

interface Options {
  kind?: 'table' | 'stream' | 'hybrid';
  replace?: Record<number, string>;
  pack?: number[];
  missingEnd?: number;
  trailer?: string;
  loop?: boolean;
}

export function pdf({ kind = 'table', replace = {}, pack = [], missingEnd, trailer = '', loop }: Options = {}) {
  const bodies = ['', ...objects];
  for (const [num, body] of Object.entries(replace)) bodies[+num] = body;
  const container = bodies.length;
  if (pack.length) {
    let head = '';
    let data = '';
    for (const num of pack) {
      head += `${num} ${data.length} `;
      data += bodies[num] + '\n';
    }
    bodies.push(stream(head + data, `/Type /ObjStm /N ${pack.length} /First ${head.length}`));
  }
  let text = '%PDF-1.7\n';
  const offsets = [0];
  function write(num: number, body: string) {
    offsets[num] = text.length;
    text += `${num} 0 obj\n${body}\n` + (num === missingEnd ? '' : 'endobj\n');
  }
  bodies.forEach((body, num) => {
    if (num && !pack.includes(num)) write(num, body);
    else offsets[num] = 0;
  });
  let at = text.length;
  const size = bodies.length + Number(kind !== 'table');
  const keys = `/Size ${size} /Root 1 0 R ${trailer}`;
  if (kind !== 'table') {
    offsets.push(at);
    const rows = offsets.map((offset, num) => {
      const index = pack.indexOf(num);
      return index >= 0 ? String.fromCharCode(2, 0, container, index)
        : String.fromCharCode(num ? 1 : 0, offset >> 8, offset & 255, 0);
    });
    write(bodies.length, stream(rows.join(''), `/Type /XRef /W [1 2 1] ${keys}`));
  }
  if (kind !== 'stream') {
    const extra = kind === 'hybrid' ? `/XRefStm ${at}` : '';
    at = text.length;
    text += `xref\n0 ${size}\n`;
    for (const offset of offsets) text += String(offset).padStart(10, '0') + (offset ? ' 00000 n \n' : ' 65535 f \n');
    text += `trailer\n<< ${keys} ${extra} ${loop ? '/Prev ' + at : ''} >>\n`;
  }
  return bytes(text + `startxref\n${at}\n%%EOF\n`);
}

export function content(file: PdfFile, page = 0) {
  return contentStreams(file, file.pages[page]!.dict).map((s) => Buffer.from(file.data(s)).toString('latin1')).join('\n');
}
