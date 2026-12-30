import { expect, test } from 'vitest';
import { decodeJpeg } from '../src/images/jpeg.js';
import { decodeJbig2 } from '../src/images/jbig2.js';
import { decodeCcitt } from '../src/images/ccitt.js';
import { decodeJpx } from '../src/images/jpx.js';
import { PictureReader } from '../src/picture.js';
import { unfilter } from '../src/filters.js';
import type { PdfFile } from '../src/file.js';
import { Stream } from '../src/objects.js';
import { dict, name } from './color/helpers.js';

function rgb(width = 1, end = 63) {
  const ids = [82, 71, 66];
  const zeros = Array(15).fill(0);
  return Uint8Array.from([255, 216, 255, 219, 0, 67, 0, ...Array(64).fill(8),
    255, 196, 0, 38, 0, 1, ...zeros, 1, 16, 1, ...zeros, 0,
    255, 192, 0, 17, 8, 0, 1, width >> 8, width & 255, 3, ...ids.flatMap(id => [id, 17, 0]),
    255, 218, 0, 12, 3, ...ids.flatMap(id => [id, 0]), 0, end, 0, 0x49, 0x7f, 255, 217]);
}

test('RGB identifiers select straight samples unless overridden', () => {
  expect([...decodeJpeg(rgb()).data]).toEqual([129, 129, 129]);
  expect(decodeJpeg(rgb(), 1).data).not.toEqual(decodeJpeg(rgb()).data);
});

test('sequential scans with zero spectral end still include AC', () => {
  expect([...decodeJpeg(rgb(1, 0), 0).data]).toEqual([129, 129, 129]);
});

test('wide JPEG and missing image data', () => {
  expect(decodeJpeg(rgb(32767)).width).toBe(32767);
  expect(() => decodeJpeg(rgb(32768))).toThrow(/too large/);
  expect(() => decodeJpeg(Uint8Array.of(49, 50, 51, 52))).toThrow(/SOI/);
});

test('large packed fax within the pixel budget', () => {
  expect(decodeCcitt(Uint8Array.of(128), { k: -1, columns: 9258, rows: 12259 }).length).toBe(1158);
});

test.each([0, 1])('JBIG2 file organisation %i', sequential => {
  const page = [0, 0, 0, 0, 48, 0, 1, 0, 0, 0, 19];
  const body = [0, 0, 0, 8, 0, 0, 0, 1, ...Array(8).fill(0), 5, 0, 0];
  const eof = [0, 0, 0, 1, 51, 0, 0, 0, 0, 0, 0];
  const bytes = Uint8Array.from([151, 74, 66, 50, 13, 10, 26, 10,sequential, 0, 0, 0, 1,
    ...page, ...(sequential ? [...body, ...eof] : [...eof, ...body])]);
  expect([...decodeJbig2(bytes).data]).toEqual([255]);
});

test('issue17871 bottom right uses arithmetic IT beyond the strip', () => {
  const bytes = Buffer.from('AAAAADAAAQAAABMAAAGPAAABkAAAAAAAAAAAAQAAAAAAAQAAAQAAAP4AAAP//f8C/v7+AAAABAAAAAQOgusZnswF8dhj8ZvBu7kH5lmpAYnsQHlXl0hZ1xJNnTTuuJwHP82smQvZ9GcFR13MZb8LPuB6PjBxoh8fq8YN9OfcLWq240DG5Ij/fuqVO8I8If0tf0OGO/jF/mu4Kxm1IjWJecd9m2l4fKLljNQy5sOs7lKUTSL/LzMicBhjw9Nrq2tdiPZPAH4Tle8r/QKbtQMV9t+BSGBaVonFzMAkFgDBjxZ5abf5acs55xeJEqdB/avvwuHwihGdVDmXWnJeAW+SUbRLfq3wJimwqcxo9t4QBVQl3h61O/XAiuZ3yTGy4A/N0pgm83qn/wAAAAIHIAEBAAAAJgAAAY8AAAGQAAAAAAAAAAAADCgAAAAEjd5E998rB2vl9Y7Qnof/AAAAAycAAQAAAB0AAAGPAAABkAAAAAAAAAAAAgAD//3/Av7+/qwB/wAAAAQxAAEAAAAA', 'base64');
  const page = decodeJbig2(bytes);
  expect(page.data.some(byte => byte !== 0)).toBe(true);
});

test('embedded JPX opacity and matte in jpx_smaskindata', () => {
  const bytes = Buffer.from('AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAABPanAyaAAAABZpaGRyAAAAAQAAAAIABAcHAAAAAAAPY29scgEAAAAAABAAAAAiY2RlZgAEAAAAAAABAAEAAAACAAIAAAADAAMAAQAAAAAAnWpwMmP/T/9RADIAAAAAAAIAAAABAAAAAAAAAAAAAAACAAAAAQAAAAAAAAAAAAQHAQEHAQEHAQEHAQH/UgAMAAAAAQAABAQAAf9cAARAQP9kACUAAUNyZWF0ZWQgYnkgT3BlbkpQRUcgdmVyc2lvbiAyLjUuNP+QAAoAAAAAACIAAf+T34AQDF/PtAgBr9+AEAxf34AQDF//2Q==', 'base64');
  const reader = new PictureReader({ unfilter } as PdfFile);
  const pixels = (mode: number) => reader.picture(new Stream(dict({
    Filter: name('JPXDecode'), SMaskInData: mode, Matte: [0, 1, 0],
  }), bytes), undefined).data;
  expect([...pixels(1)]).toEqual([128, 255, 128, 128, 0, 255, 0, 0]);
  expect([...pixels(2).slice(0, 4)]).toEqual([255, 255, 255, 128]);
});

test('grey JP2 with opacity first and a type 2 channel definition', () => {
  const bytes = Buffer.from([
    '0000000c 6a502020 0d0a870a 00000014 66747970 6a703220 00000000 6a703220',
    '00000043 6a703268 00000016 69686472 00000001 00000001 0002 07070000',
    '0000000f 636f6c72 010000 00000011',
    '00000016 63646566 0002 000000020000 000100000001',
    '0000005e 6a703263 ff4f ff51 002c 0000 00000001 00000001 00000000 00000000',
    '00000001 00000001 00000000 00000000 0002 070101 070101',
    'ff52 000c 00000001000004040001 ff5c 0004 2040',
    'ff90 000a 0000 00000010 0000 ff93 0000 ffd9',
  ].join('').replace(/ /g, ''), 'hex');
  const reader = new PictureReader({ unfilter } as PdfFile);
  expect(decodeJpx(bytes).alpha).toBe(1);
  const stream = new Stream(dict({ Filter: name('JPXDecode'), SMaskInData: 2 }), bytes);
  expect([...reader.picture(stream, undefined).data]).toEqual([255, 255, 255, 128]);
});
