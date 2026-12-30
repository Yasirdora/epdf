import { expect, it } from 'vitest';
import { Dict, Name, PdfString, Ref } from '../src/objects.js';
import { END, Parser, Word } from '../src/parser.js';
import { bytes } from './helpers/pdf.js';

const parse = (s: string) => new Parser(bytes(s));

it('reads arrays of numbers, booleans, null and escaped names inside dictionaries', () => {
  const dict = parse('<< /A [true false null -2 /A#20B#2f] >>').value() as Dict;
  expect(dict.get('A')).toEqual([true, false, null, -2, Name.of('A B/')]);
});

it('skips comments and stray closing brackets between operators', () => {
  const p = parse('% q\r\n] >> cm % tail');
  expect(p.next()).toEqual(new Word('cm'));
  expect(p.next()).toBe(END);
});

it('recognizes references only in file objects', () => {
  const data = bytes('12 3 R');
  expect(new Parser(data, 0, { resolve: () => null }).next()).toEqual(new Ref(12, 3));
  expect(new Parser(data).next()).toBe(12);
});

it('accepts unusual signs and decimal points', () => {
  expect(parse('[+.5 --3 4.]').value()).toEqual([0.5, -3, 4]);
});

it('keeps exponent notation together as a word', () => {
  expect(parse('1e5').next()).toEqual(new Word('1e5'));
});

it('allows an operator immediately after a number', () => {
  const p = parse('1rg');
  expect([p.next(), p.next()]).toEqual([1, new Word('rg')]);
});

it('balances nested parentheses and decodes escapes and continued lines', () => {
  const s = parse('(a(b)\\)\\(\\\\\\101\\n\\r\\t\\b\\f\\\r\nb\r\nc)').value() as PdfString;
  expect(s.latin1).toBe('a(b))(\\A\n\r\t\b\fb\nc');
});

it('pads a final hex nibble even at end of input', () => {
  expect((parse('<4 1 F').value() as PdfString).latin1).toBe('Að');
});

it('keeps complete items of a truncated dictionary and array', () => {
  expect((parse('<< /A [1 2').value() as Dict).numbers('A')).toEqual([1, 2]);
});

it('does not invent a null byte for a dangling escape', () => {
  expect((parse('(abc\\').value() as PdfString).latin1).toBe('abc');
});

it('stops excessive nesting before exhausting the stack', () => {
  expect(() => parse('['.repeat(1000)).next()).toThrow(/nested too deeply/);
});
