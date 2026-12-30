import { expect, it } from 'vitest';
import { PdfFile } from '../src/file.js';
import { apply, invert, multiply, pageMatrix, pageSize } from '../src/matrix.js';
import { pdf } from './helpers/pdf.js';

it('applies the inner transform first', () => {
  const map = multiply([2, 0, 0, 3, 0, 0], [1, 0, 0, 1, 4, 5]);
  expect(apply(map, 1, 2)).toEqual([10, 21]);
  expect(apply(invert(map)!, 10, 21)).toEqual([1, 2]);
});

it('declines to invert a singular matrix', () => {
  expect(invert([1, 2, 2, 4, 5, 6])).toBeUndefined();
});

it.each([[0, 10, 80], [90, 10, 20], [180, 50, 20], [270, 50, 80]])('maps the visible top left to zero at %i degrees', (angle, x, y) => {
  const file = new PdfFile(pdf({ replace: { 3: `<< /Type /Page /CropBox [10 20 50 80] /UserUnit 2 /Rotate ${angle} >>` } }));
  const page = file.pages[0]!;
  expect(apply(pageMatrix(page, 3), x, y)).toEqual([0, 0]);
  expect(pageSize(page)).toEqual(angle % 180 ? { width: 120, height: 80 } : { width: 80, height: 120 });
});
