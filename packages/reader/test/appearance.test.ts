import { expect, it } from 'vitest';
import { describe } from '../src/appearance.js';
import { dict, name } from './color/helpers.js';

it('insets a reversed square by half the border and paints both colours', () => {
  const form = describe(dict({ Subtype: name('Square'), Rect: [20, 10, 0, 0], BS: dict({ W: 2 }), C: [1, 0, 0], IC: [0.5] }))!;
  expect(Buffer.from(form.raw).toString()).toContain('2 w 1 0 0 RG 0.5 g\n1 1 18 8 re B');
});

it('multiplies a translucent highlight over the text', () => {
  const form = describe(dict({ Subtype: name('Highlight'), Rect: [0, 0, 8, 4], CA: 0.4, QuadPoints: [0, 4, 8, 4, 0, 0, 8, 0] }))!;
  const state = form.dict.dict('Resources')!.dict('ExtGState')!.dict('G')!;
  expect(state.name('BM')).toBe('Multiply');
  expect(state.number('ca')).toBe(0.4);
  expect(Buffer.from(form.raw).toString()).toContain('0 4 m 8 4 l 8 0 l 0 0 l h f');
});

it('skips a square with a truncated rectangle', () => {
  expect(describe(dict({ Subtype: name('Square'), Rect: [0, 1] }))).toBeUndefined();
});

it('ignores an unknown subtype even when it names a prototype method', () => {
  expect(describe(dict({ Subtype: name('toString'), Rect: [0, 0, 1, 1] }))).toBeUndefined();
});

it('declines a squiggle that would need millions of segments', () => {
  const annotation = dict({ Subtype: name('Squiggly'), Rect: [0, 0, 4000000, 4], QuadPoints: [0, 4, 4000000, 4, 0, 0, 4000000, 0] });
  expect(Boolean(describe(annotation))).toBe(false);
});

it('alternates the heights of a short squiggle', () => {
  const form = describe(dict({ Subtype: name('Squiggly'), Rect: [0, 0, 6, 4], QuadPoints: [0, 4, 6, 4, 0, 0, 6, 0] }))!;
  expect(Buffer.from(form.raw).toString()).toContain('0 1 m 2 3 l 4 1 l S');
});
