import { expect, it } from 'vitest';
import { openCrypt, PasswordNeeded } from '../src/crypt.js';
import { makeFunction } from '../src/functions.js';
import { PdfString } from '../src/objects.js';
import { dict, name, program, read } from './color/helpers.js';

const hex = (s: string) => new PdfString(new Uint8Array(Buffer.from(s, 'hex')));
const id = hex('061046f3e5aef840af0a1519dae542b6').bytes;

// Encryption entries and object 19 from issue19484_1 and issue19484_2.
it.each([
  [5, '8a1dae2eb45c5cc580269a1e4a4bbee55881274b427f3f92465ecbea7bff2334',
    '7f995c2cf48b82990a16f1d52f34ea54', 'e8af5264382412cee70aeccad35a370b050431958bebc4873edb1da80adddbc026f7f7f832'],
  [6, '95a4d6606d0db28ff2e7d494f75f09de22e1b732f2e253c29f3b365aa7af0bcd',
    '8aae39420b12df6eb6ce2f356af1de26', 'c8d37d9f962aa534635ea5a39f32985394360fb97467bf9365eb93b44dc05ce806ab6674df'],
] as const)('recognizes a zero-extended %i-byte object key', (length, o, u, data) => {
  const filter = dict({ CFM: name('V2'), Length: length, AuthEvent: name('DocOpen') });
  const encrypt = dict({ Filter: name('Standard'), V: 4, R: 4, Length: length * 8, P: -3392,
    EncryptMetadata: false, O: hex(o), U: hex(u + '00'.repeat(16)), CF: dict({ StdCF: filter }),
    StmF: name('StdCF'), StrF: name('StdCF') });
  const bytes = openCrypt(encrypt, id).stream(hex(data).bytes, 19, 0);
  expect(new PdfString(bytes).latin1).toContain('/Fm0 Do');
  // Object 4 is a compressed page tree, read before page content.
  const tree = hex(length === 5
    ? '240fe6683aa7ba74029834b2ab36225e679b4a2e88e0be1578779568a9859b51dacbf876fa9c4564bc2771781be930b56921'
    : 'd9a560ed4e86ed88da9393bb9abc2f5d1ba81998154b8d81dc290613ca3141f3d758744938f599436edc4d78d09768ed9dcb');
  const opened = openCrypt(encrypt, id);
  expect(opened.stream(tree.bytes, 4, 0).slice(0, 2)).toEqual(Uint8Array.of(0x68, 0xde));
  expect(opened.string(hex(data).bytes, 19, 0)).toEqual(bytes);
});

it('ignores owner padding and accepts only the significant half of a revision 3 U', () => {
  const encrypt = dict({ Filter: name('Standard'), V: 2, R: 3, Length: 128, P: -4,
    O: hex('566fa873ee33c797cd3b904fdadf814afa34df9a38f6ed41b984e2c6da2aa6f5' + '00'),
    U: hex('b701bcc53ee210280e3a1e62bd9d74b3') });
  expect(openCrypt(encrypt, new TextEncoder().encode('07bd6b26c979b15e9c5f5eeb09ba79bb')).owner).toBe(false);
});

it('defers EFOpen authentication until encrypted content is requested', () => {
  const filter = dict({ CFM: name('AESV3'), AuthEvent: name('EFOpen') });
  const encrypt = dict({ Filter: name('Standard'), V: 5, R: 6, P: -4, CF: dict({ Secure: filter }),
    EFF: name('Secure'), O: hex('00'.repeat(80)), U: hex('00'.repeat(80)),
    OE: hex('00'.repeat(32)), UE: hex('00'.repeat(32)), Perms: hex('00'.repeat(16)) });
  const opened = openCrypt(encrypt, id);
  expect(opened.stream(id, 1, 0)).toEqual(id);
  expect(opened.string(id, 2, 0)).toEqual(id);
  expect(() => opened.stream(id, 3, 0, 'Secure')).toThrow(PasswordNeeded);
});

it('uses domain minima for missing inputs and ignores spare inputs', () => {
  const f = makeFunction(program('{add}', [0, 1, 2, 4], [0, 5]), read);
  expect(f([1])).toEqual([3]);
  expect(f([1, 4, NaN])).toEqual([5]);
});

it('rejects a bare sign in a calculator', () => {
  expect(() => makeFunction(program('{+}', [0, 1], [0, 1, 0, 1, 0, 1]), read)).toThrow(/not supported/);
});

it('returns all nine DeviceN tints and averages two shading coordinates', () => {
  const range = Array.from({ length: 9 }, () => [0, 1]).flat();
  const tints = program('{ dup dup dup dup dup dup dup dup }', [0, 1], range);
  expect(makeFunction(tints, read)([0.4])).toEqual(Array(9).fill(0.4));
  const gray = program('{ add 0.5 mul }', [0, 1, 0, 1]);
  expect(makeFunction(gray, read)([0.25, 1])).toEqual([0.625]);
});

// Padded revision 6 entries from empty_protected.pdf and an IV-only stream as in secHandler.pdf.
it('reads padded AES entries and an empty stream containing only its IV', () => {
  const pad = '00'.repeat(79);
  const encrypt = dict({ Filter: name('Standard'), V: 5, R: 6, P: -1052,
    CF: dict({ StdCF: dict({ CFM: name('AESV3') }) }), StmF: name('StdCF'),
    O: hex('a058f580d058b34c99e6b8d67a36a9fc82d0fceddee08931ab797ec0a17375b4083511771f69d56f7b91d36d961526ff' + pad),
    U: hex('d0264e6f9ad27a6164c2b9a41fa7e7ca445f178c733d679882a7dc330b6ccd096a182e3342ff19d4f514a1c29e669b02' + pad),
    OE: hex('3dd9dea0fb9f5d9ff189f78b884ee2a1ff016b0bebd1ddac137f31f37ee01b0e'),
    UE: hex('bdbe44ebd633100e1aac7f3ff9cebb9d3ffab645ba309702581243d6fc551232'),
    Perms: hex('33b7be7d41ba1bb5de8f8d82c03263a5') });
  expect(openCrypt(encrypt, id).stream(new Uint8Array(16), 1, 0)).toHaveLength(0);
});
