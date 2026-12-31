import { expect, it } from 'vitest';
import {
  StandardEncoding, WinAnsiEncoding, MacRomanEncoding, MacExpertEncoding, SymbolEncoding,
  ZapfDingbatsEncoding, unicodeOfGlyphName, glyphNameOfUnicode,
} from '../../src/encodings.js';

it.each([
  ['Standard', StandardEncoding, 149], ['WinAnsi', WinAnsiEncoding, 224],
  ['MacRoman', MacRomanEncoding, 208], ['MacExpert', MacExpertEncoding, 165],
  ['Symbol', SymbolEncoding, 189], ['ZapfDingbats', ZapfDingbatsEncoding, 188],
] as const)('counts all %s entries and resolves every assigned name', (_, encoding, count) => {
  expect(encoding).toHaveLength(256);
  expect(encoding.filter(Boolean)).toHaveLength(count);
  for (const name of encoding) {
    if (!name) expect(name).toBe('');
    else {
      const code = unicodeOfGlyphName(name);
      expect(code, name).toBeDefined();
      expect(unicodeOfGlyphName(glyphNameOfUnicode(code!)!)).toBe(code);
    }
  }
});

it('checks Annex D octal positions, including the footnotes', () => {
  expect(StandardEncoding[0o47]).toBe('quoteright');
  expect(StandardEncoding[0o256]).toBe('fi');
  expect(MacRomanEncoding[0o236]).toBe('ucircumflex');
  expect(MacRomanEncoding[0o312]).toBe('space');
  expect(MacRomanEncoding[0o333]).toBe('currency');
  expect(WinAnsiEncoding[0o200]).toBe('Euro');
  expect(WinAnsiEncoding[0o215]).toBe('bullet');
  expect(WinAnsiEncoding[0o236]).toBe('zcaron');
  expect(WinAnsiEncoding[0o240]).toBe('space');
  expect(WinAnsiEncoding[0o255]).toBe('hyphen');
  expect(MacExpertEncoding[0o131]).toBe('ffi');
  expect(SymbolEncoding[0o104]).toBe('Delta');
  expect(SymbolEncoding[0o347]).toBe('parenleftex');
  expect(ZapfDingbatsEncoding[0o43]).toBe('a202');
  expect(ZapfDingbatsEncoding[0o376]).toBe('a191');
});

it.each([
  ['A.swash', 65], ['f_f_i.alt', 102], ['ffi', 0xfb03], ['uni20AC', 0x20ac], ['uni00660069', 102],
  ['u1F642.alt', 0x1f642], ['u10FFFF', 0x10ffff], ['Omega', 0x2126], ['Omegagreek', 0x3a9],
  ['mu', 0xb5], ['Delta', 0x2206], ['Aogonek', 0x104], ['afii10023', 0x401], ['afii10097', 0x44f],
  ['afii57664', 0x5d0], ['afii57415', 0x627], ['afii57470', 0x647], ['a1', 0x2701],
  ['a202', 0x2703], ['SF010000', 0x250c], ['greaterequal', 0x2265],
] as const)('resolves %s', (name, code) => expect(unicodeOfGlyphName(name)).toBe(code));

it.each(['', '.notdef', 'g33', 'cid0041', 'uniD800', 'uni0061DFFF', 'u110000', 'uni1F600', 'u123',
  'constructor', '__proto__'])('rejects %s', name => expect(unicodeOfGlyphName(name)).toBeUndefined());

it('prefers AGLFN over aliases and dingbat names', () => {
  expect(glyphNameOfUnicode(0x20ac)).toBe('Euro');
  expect(glyphNameOfUnicode(0x2192)).toBe('arrowright');
  expect(glyphNameOfUnicode(0x410)).toBe('afii10017');
  expect(glyphNameOfUnicode(0xd800)).toBeUndefined();
});
