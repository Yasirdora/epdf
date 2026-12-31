import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { PdfFile } from '../src/file.js';
import { contentStreams } from '../src/content.js';
import { pdf, stream } from './helpers/pdf.js';

it('opens and decodes 300 seeded mutations or reports a useful error', () => {
  let seed = 0xface1234;
  function random(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * limit);
  }
  const packed = stream(deflateSync('q Q').toString('latin1'), '/Filter /FlateDecode');
  const originals = [pdf(), pdf({ kind: 'stream', pack: [3, 4], replace: { 5: packed } }), pdf({ kind: 'hybrid', pack: [2] })];
  let decoded = 0;
  for (let i = 0; i < 300; i++) {
    let data = Buffer.from(originals[i % 3]!);
    const edits = 1 + random(5);
    for (let j = 0; j < edits; j++) {
      const at = random(data.length);
      data[at] = data[at]! ^ (1 + random(255));
    }
    if (random(5) === 0) data = data.subarray(0, random(data.length));
    try {
      const file = new PdfFile(data);
      for (const page of file.pages) {
        for (const item of contentStreams(file, page.dict)) {
          file.data(item);
          decoded++;
        }
      }
    } catch (error) {
      expect(error, 'mutation ' + i).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(RangeError);
      expect((error as Error).message).toMatch(/\S/);
    }
  }
  expect(decoded).toBeGreaterThan(0);
}, 5000);
