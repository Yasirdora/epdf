import { expect, it } from 'vitest';
import { CMap } from '../src/cmap.js';
import { bytes } from './helpers/pdf.js';

const parse = (s: string) => CMap.parse(bytes(s), () => undefined);

it('matches every byte of a variable length code space', () => {
  const map = parse('2 begincodespacerange <00> <7f> <8140> <82fe> endcodespacerange');
  expect(map.read(Uint8Array.of(0x81, 0x41), 0)).toEqual({ code: 0x8141, length: 2 });
  expect(map.read(Uint8Array.of(0x82, 0x41), 0)).toEqual({ code: 0x8241, length: 2 });
});

it('takes a code that starts well and goes wrong as one unknown code of full length', () => {
  const map = parse('2 begincodespacerange <00> <7f> <8140> <82fe> endcodespacerange');
  expect(map.read(Uint8Array.of(0x82, 1), 0)).toEqual({ code: -1, length: 2 });
});

it('reads vertical CIDs from ranges and single mappings', () => {
  const map = parse('/WMode 1 def 1 begincidrange <10> <20> 50 endcidrange 1 begincidchar <30> 2 endcidchar');
  expect(map.vertical).toBe(true);
  expect([map.cid(17), map.cid(48), map.cid(49)]).toEqual([51, 2, undefined]);
});

it('decodes single, consecutive and explicit UTF-16 destinations', () => {
  const map = parse('1 beginbfchar <01> <d83dde00> endbfchar 2 beginbfrange <02> <03> <0041> <04> <05> [<00660069> <20ac>] endbfrange');
  expect([...map.texts.values()]).toEqual(['😀', 'A', 'B', 'fi', '€']);
});

it('consumes the last byte of a truncated identity code', () => {
  expect(CMap.identity(false).read(Uint8Array.of(7), 0)).toEqual({ code: -1, length: 1 });
});
