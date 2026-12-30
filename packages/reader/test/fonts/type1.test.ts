import { expect, it } from 'vitest';
import { openFont } from '../../src/fonts/index.js';
import { long, numbers as num, text, zeros } from './fixtures.js';

function encode(bytes: number[], seed: number, lenIV = 4) {
  if (lenIV < 0) return bytes;
  let state = seed;
  return zeros(lenIV).concat(bytes).map(value => {
    const cipher = value ^ Math.floor(state / 256);
    state = (52845 * (state + cipher) + 22719) % 65536;
    return cipher;
  });
}

function segment(type: number, bytes: number[]) {
  return [128, type, ...long(bytes.length).reverse(), ...bytes];
}

interface Options {
  form?: 'pfb' | 'hex' | 'pdf' | 'plain';
  lenIV?: number;
  encoding?: string;
  subrs?: number[][];
}

function type1(chars: Record<string, number[]>, options: Options = {}) {
  const { form = 'pdf', lenIV = 4, encoding = 'StandardEncoding', subrs = [] } = options;
  const header = text(`%!PS-AdobeFont-1.0: Fixture 1.0
12 dict begin
/FontName /Fixture def
/FontType 1 def
/Notice (eexec ignored) def
/FontMatrix [0.002 0 0 0.003 1 -1] readonly def
/Encoding ${encoding} readonly def
currentdict end
${form === 'plain' ? '' : 'currentfile eexec\r\n'}`);
  const body = text(`dup /Private 8 dict dup begin
/RD {string currentfile exch readstring pop} bind def
/lenIV ${lenIV} def
/Subrs ${subrs.length} array
`);
  for (const [i, bytes] of subrs.entries()) {
    const data = encode(bytes, 4330, lenIV);
    body.push(...text(`dup ${i} ${data.length} -| `), ...data, ...text(' NP\n'));
  }
  body.push(...text(`ND 2 index /CharStrings ${Object.keys(chars).length} dict dup begin\n`));
  for (const [name, bytes] of Object.entries(chars)) {
    const data = encode(bytes, 4330, lenIV);
    body.push(...text(`/${name} ${data.length} RD `), ...data, ...text(' ND\n'));
  }
  body.push(...text('end end mark currentfile closefile\n'));
  const cipher = encode(body, 55665);
  const tail = text('\n' + '0'.repeat(512) + '\ncleartomark\n');
  switch (form) {
    case 'pfb': return Uint8Array.from([
      ...segment(1, header), ...segment(2, cipher.slice(0, 40)),
      ...segment(2, cipher.slice(40)), ...segment(1, tail), 128, 3,
    ]);
    case 'hex': {
      const hex = Buffer.from(cipher).toString('hex').replace(/.{64}/g, '$&\r\n');
      return Uint8Array.from(header.concat(text(hex), tail));
    }
    case 'plain': return Uint8Array.from(header.concat(body));
    case 'pdf': return Uint8Array.from(header.concat(cipher, tail));
  }
}

const width = [...num(10, 500), 13];
const a = [...width, ...num(20, 30), 21, ...num(5, 10), 5, 9, 14];
const path = [0, 30, 30, 1, 35, 40, 3];

it.each(['pdf', 'hex', 'pfb', 'plain'] as const)('opens %s and honors StandardEncoding', form => {
  const font = openFont(type1({ A: a, '.notdef': [14] }, { form }));
  expect(font.kind).toBe('type1');
  expect(font.glyphCount).toBe(2);
  expect(font.nameOf(0)).toBe('.notdef');
  expect(font.byName('A')).toBe(1);
  expect(font.builtIn(65)).toBe(1);
  expect(font.outline(1)).toEqual(path);
  expect(font.matrix).toEqual([0.002, 0, 0, 0.003, 1, -1]);
  expect(font.advance(1)).toBe(500);
});

it.each([-1, 0, 1, 8])('reads lenIV %i and executes sbw, div and Subrs', lenIV => {
  const glyph = [...num(3, 4), 255, ...long(72000), ...num(100), 12, 12, 139, 12, 7,
    ...num(1, 2), 21, 139, 10, 14];
  const font = openFont(type1({ foo: glyph }, {
    lenIV, subrs: [[...num(50), 6, 11]],
    encoding: '256 array 0 1 255 {1 index exch /.notdef put} for dup 65 /foo put',
  }));
  expect(font.byName('foo')).toBe(font.builtIn(65));
  expect(font.advance(1)).toBe(720);
  expect(font.outline(1)).toEqual([0, 4, 6, 1, 54, 6, 3]);
});

it('reads a literal array and applies seac sidebearings in glyph space', () => {
  const accent = [...num(3, 100), 13, ...num(0, 0), 21, ...num(5), 7, 14];
  const combined = [...width, ...num(3, 12, 50, 65, 194), 12, 6];
  const f = openFont(type1({ A: a, acute: accent, Aacute: combined }, {
    encoding: '[/.notdef /Aacute /acute /A]',
  }));
  expect(f.builtIn(1)).toBe(3);
  expect(f.advance(3)).toBe(500);
  expect(f.outline(3)).toEqual([...path, 0, 22, 50, 1, 22, 55, 3]);
});

it('preserves the current point across closepath', () => {
  const g = [...a.slice(0, -1), ...num(-5, -5), 21, ...num(7), 7, 14];
  expect(openFont(type1({ A: g })).outline(1)).toEqual([...path, 0, 30, 35, 1, 30, 42, 3]);
});

it('decodes the flex coordinates in Adobe Type 1 §8.3, figure 8e', () => {
  const subrs = [
    [...num(3, 0), 12, 16, 12, 17, 12, 17, 12, 33, 11],
    [...num(0, 1), 12, 16, 11],
    [...num(0, 2), 12, 16, 11],
    [11],
    [...num(1, 2), 1, 11],
  ];
  const g = [...num(0, 500), 13, ...num(4, 1, 3), 12, 16, 12, 17, 10,
    ...num(100, -10), 21, ...num(1), 10];
  for (const delta of [[50, 0], [-35, 0], [10, 10], [25, 0], [25, 0], [10, -10], [15, 0]]) {
    g.push(...num(...delta), 21, ...num(2), 10);
  }
  g.push(...num(50, 200, -10, 0), 10, ...num(5), 6, 14);
  const font = openFont(type1({ curve: g }, { subrs }));
  expect(font.outline(1)).toEqual([0, 100, -10,
    2, 115, -10, 125, 0, 150, 0, 2, 175, 0, 185, -10, 200, -10, 1, 205, -10, 3]);
});

it('bounds recursive Subrs and rejects unknown OtherSubrs', () => {
  const font = openFont(type1({
    bad: [...width, 139, 10, 14],
    unknown: [...width, ...num(0, 5), 12, 16, 14],
  }, { subrs: [[139, 10, 11]] }));
  expect(font.outline(1)).toEqual([]);
  expect(() => font.outline(2)).toThrow(/^fonts: .*not supported/);
});

it('reports short PFB segments, damaged eexec and invalid binary lengths', () => {
  expect(() => openFont(Uint8Array.of(128, 1, 255, 255, 255, 255))).toThrow(/^fonts:/);
  expect(() => openFont(Uint8Array.from(text('%!PS\neexec\n00')))).toThrow(/^fonts:/);
  expect(() => openFont(Uint8Array.from(text('/CharStrings 1 dict /A 999999 RD ')))).toThrow(/^fonts:/);
});
