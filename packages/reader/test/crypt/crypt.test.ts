import { createCipheriv, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCrypt, PasswordNeeded } from '../../src/crypt.js';
import { rc4 } from '../../src/crypt/rc4.js';
import { Dict, Name, PdfString, type PdfValue } from '../../src/objects.js';

function dict(entries: Record<string, PdfValue>): Dict {
  const result = new Dict();
  for (const [key, value] of Object.entries(entries)) result.entries.set(key, value);
  return result;
}

const name = Name.of;
const base64 = (data: string) => new Uint8Array(Buffer.from(data, 'base64'));
const pdf = (data: string) => new PdfString(base64(data));
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();

// pypdf 6.21.4, one blank page with a content stream and the default Producer.
const id = base64('MDdiZDZiMjZjOTc5YjE1ZTljNWY1ZWViMDliYTc5YmI=');
const samples = [
  {
    R: 2, password: 'reader',
    O: 'k/4NUlSrTJZEaT8zwHy1T1h9zh4mgv6ezqYQeh72MN0=',
    U: 'ZDtXeFbu3tnammaGzmjrLnnLF/BPCXhR3KSeXZgTsmU=',
    producer: 'lAmiFUg=', stream: 'icaf8rZZXx5pk1v7HUCnXbQHLCVD/GI=',
  },
  {
    R: 3, password: 'reader',
    O: 'DLWHScU0ZWnnZZBsr2TkQppMINbplv3vlj6bUID54IM=',
    U: 'cvrz8fSOjrX587k0KmrUbSi/Tl5OdYpBZABOVv/6AQg=',
    producer: 'j3X3vzc=', stream: 'lQVl31aQM4zfMJR7bxXdW1HFHChEy5U=',
  },
  {
    R: 3, password: '',
    O: 'Vm+oc+4zx5fNO5BP2t+BSvo035o49u1BuYTixtoqpvU=',
    U: 'twG8xT7iECgOOh5ivZ10syi/Tl5OdYpBZABOVv/6AQg=',
    producer: '0gCCNIg=', stream: '/2QNxeFA2KBYjXKUSJyaB1yQoqB/+Sg=',
  },
];

function sample(index: number): Dict {
  const { R, O, U } = samples[index]!;
  const encrypt = dict({ Filter: name('Standard'), R, V: R - 1, P: 4294967292, O: pdf(O), U: pdf(U) });
  if (R === 3) encrypt.entries.set('Length', 128);
  return encrypt;
}

describe('pypdf RC4 documents', () => {
  for (const [index, data] of samples.entries()) {
    it('decrypts sample ' + index + ' as user and owner', () => {
      const encrypt = sample(index);
      for (const password of [data.password, 'owner']) {
        const opened = openCrypt(encrypt, id, password);
        expect(opened.owner).toBe(password === 'owner');
        expect(opened.permissions).toBe(-4);
        expect(opened.encryptMetadata).toBe(true);
        expect(text(opened.string(base64(data.producer), 1, 0))).toBe('pypdf');
        expect(text(opened.stream(base64(data.stream), 5, 0))).toBe('BT (Hello, PDF!) Tj ET\n');
        expect(opened.stream(id, 5, 0, 'Identity')).toEqual(id);
      }
    });
  }

  it('falls back to the empty password', () => {
    expect(openCrypt(sample(2), id).owner).toBe(false);
    expect(openCrypt(sample(2), id, 'wrong').owner).toBe(false);
    expect(openCrypt(sample(2), id, '漢字').owner).toBe(false);
  });

  it('requires a matching password and first identifier', () => {
    expect(() => openCrypt(sample(0), id)).toThrow(PasswordNeeded);
    expect(() => openCrypt(sample(1), id, 'wrong')).toThrow(PasswordNeeded);
    expect(() => openCrypt(sample(1), new Uint8Array(), 'reader')).toThrow(PasswordNeeded);
  });
});

const iv = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
function aes(key: Uint8Array, input: Uint8Array, vector: Uint8Array | null, padding = false): Buffer {
  const mode = vector ? 'cbc' : 'ecb';
  const cipher = createCipheriv('aes-' + key.length * 8 + '-' + mode, key, vector);
  cipher.setAutoPadding(padding);
  return Buffer.concat([cipher.update(input), cipher.final()]);
}

function md5(...parts: Uint8Array[]): Buffer {
  return createHash('md5').update(Buffer.concat(parts)).digest();
}

function legacy(length: number, metadata = false) {
  const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
  const user = Buffer.concat([Buffer.from('a080189ee9', 'hex'), padding]).subarray(0, 32);
  const owner = Buffer.from('12345678901234567890123456789012');
  function stretch(seed: Buffer, count: number): Buffer {
    let hash = seed;
    for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, count));
    return hash.subarray(0, length);
  }
  function encode(key: Buffer, bytes: Uint8Array): Uint8Array {
    for (let i = 0; i < 20; i++) bytes = rc4(Uint8Array.from(key, b => b ^ i), bytes);
    return bytes;
  }
  const O = encode(stretch(md5(owner), 16), user);
  const key = stretch(md5(user, O, Buffer.from('fcffffff', 'hex'), id,
    Buffer.alloc(metadata ? 0 : 4, 255)), length);
  const U = Buffer.concat([encode(key, md5(padding, id)), Buffer.alloc(16, 42)]);
  const filters = dict({
    Main: dict({ CFM: name('AESV2'), Length: 16 }),
    Other: dict({ CFM: name('V2'), Length: length }),
    Plain: dict({ CFM: name('None') }),
  });
  const encrypt = dict({
    Filter: name('Standard'), V: 4, R: 4, P: -4, Length: length * 8, EncryptMetadata: metadata,
    O: new PdfString(O), U: new PdfString(U), CF: filters, EFF: name('Other'),
    StrF: name('Other'), StmF: name(length === 16 ? 'Main' : 'Other'),
  });
  const suffix = Buffer.from('563412cdab', 'hex');
  const streamKey = md5(key, suffix, Buffer.from('sAlT'));
  const stringKey = md5(key, suffix).subarray(0, Math.min(16, length + 5));
  return { encrypt, streamKey, stringKey, filters };
}

describe('revision 4 and crypt filters', () => {
  const num = 0x123456, gen = 0xabcd;
  const plain = Buffer.from('An encrypted object');
  const password = '€•˘žé';

  it.each([5, 7, 10, 16])('uses a %i-byte RC4 key and PDFDocEncoding', length => {
    const { encrypt, stringKey } = legacy(length);
    for (const pass of [password, '12345678901234567890123456789012extra']) {
      const opened = openCrypt(encrypt, id, pass);
      expect(opened.owner).toBe(pass !== password);
      expect(opened.encryptMetadata).toBe(false);
      expect(text(opened.string(rc4(stringKey, plain), num, gen))).toBe(plain.toString());
    }
  });

  it('uses StmF, StrF, EFF and stream overrides independently', () => {
    const { encrypt, streamKey, stringKey } = legacy(16, true);
    const data = Buffer.concat([iv, aes(streamKey, plain, iv, true)]);
    const copy = Buffer.from(data);
    const opened = openCrypt(encrypt, id, password);
    expect(text(opened.stream(data, num, gen))).toBe(plain.toString());
    expect(data).toEqual(copy);
    const other = rc4(stringKey, plain);
    expect(text(opened.stream(other, num, gen, encrypt.name('EFF')))).toBe(plain.toString());
    expect(text(opened.string(other, num, gen))).toBe(plain.toString());
    expect(opened.stream(data, num, gen, 'Identity')).toEqual(data);
    expect(opened.stream(data, num, gen, 'Plain')).toEqual(data);
    expect(() => opened.stream(data, num, gen, 'Unknown')).toThrow(/^crypt: .*not supported/);
  });

  it('defaults to Identity and allows encrypted attachments', () => {
    const { encrypt, stringKey } = legacy(16);
    encrypt.entries.delete('StrF');
    encrypt.entries.delete('StmF');
    const opened = openCrypt(encrypt, id, password);
    expect(opened.string(plain, num, gen)).toEqual(plain);
    expect(opened.stream(plain, num, gen)).toEqual(plain);
    expect(text(opened.stream(rc4(stringKey, plain), num, gen, 'Other'))).toBe(plain.toString());
  });

  it('keeps complete blocks of a truncated stream, including a possible pad byte', () => {
    const { encrypt, streamKey } = legacy(16);
    const block = Buffer.alloc(16, 1);
    const data = Buffer.concat([iv, aes(streamKey, block, iv, true)]);
    const opened = openCrypt(encrypt, id, password);
    expect(opened.stream(data.subarray(0, 37), num, gen)).toEqual(new Uint8Array(block));
    expect(() => opened.stream(data.subarray(0, 31), num, gen)).toThrow(/^crypt:/);
    expect(opened.stream(new Uint8Array(), num, gen)).toHaveLength(0);
  });
});

// Independent writer for Algorithms 8–10. Passwords here are already normalized.
function modern(revision: number, userPassword: string, metadata = true) {
  const key = Buffer.from('0123456789abcdefghijklmnopqrstuv');
  const zero = Buffer.alloc(16);
  function credentials(password: string, salts: Buffer, user = Buffer.alloc(0)) {
    const input = Buffer.from(password).subarray(0, 127);
    function derive(salt: Buffer) {
      let digest = createHash('sha256').update(input).update(salt).update(user).digest();
      if (revision === 5) return digest;
      let rounds = 0;
      let last = 0;
      while (rounds < 64 || rounds < last + 32) {
        const unit = Buffer.concat([input, digest, user]);
        const data = Buffer.concat(Array<Buffer>(64).fill(unit));
        const encoded = aes(digest.subarray(0, 16), data, digest.subarray(16, 32));
        const value = BigInt('0x' + encoded.subarray(0, 16).toString('hex'));
        const algorithm = ['sha256', 'sha384', 'sha512'][Number(value % 3n)]!;
        digest = createHash(algorithm).update(encoded).digest();
        last = encoded[encoded.length - 1]!;
        rounds++;
      }
      return digest.subarray(0, 32);
    }
    return {
      entry: Buffer.concat([derive(salts.subarray(0, 8)), salts]),
      wrapped: aes(derive(salts.subarray(8)), key, zero),
    };
  }

  const user = credentials(userPassword, Buffer.from('userSaltkeySalt1'));
  const owner = credentials('ownér', Buffer.from('ownrSaltkeySalt2'), user.entry);
  const permissions = Buffer.alloc(16, 255);
  permissions.writeInt32LE(-1028);
  permissions.write(metadata ? 'Tadb' : 'Fadb', 8);
  permissions.write('salt', 12);
  const encrypt = dict({
    Filter: name('Standard'), R: revision, V: 5, Length: 256, P: -1028, EncryptMetadata: metadata,
    O: new PdfString(owner.entry), U: new PdfString(user.entry),
    OE: new PdfString(owner.wrapped), UE: new PdfString(user.wrapped),
    Perms: new PdfString(aes(key, permissions, null)),
    CF: dict({ StdCF: dict({ CFM: name('AESV3'), Length: 32 }) }),
    StmF: name('StdCF'), StrF: name('StdCF'),
  });
  function encode(data: Uint8Array) {
    return Buffer.concat([iv, aes(key, data, iv, true)]);
  }
  return { encrypt, encode };
}

describe('AES-256', () => {
  it.each([5, 6])('opens R%i as user and owner with normalized UTF-8', revision => {
    const { encrypt, encode } = modern(revision, 'fi le 𐐀', false);
    const plain = Buffer.from('An AES-256 string');
    const encrypted = encode(plain);
    for (const password of ['ﬁ\u2002le\u00a0𐐀', 'owne\u0301r']) {
      const opened = openCrypt(encrypt, id, password);
      expect(opened.owner).toBe(password.startsWith('own'));
      expect(opened.permissions).toBe(-1028);
      expect(opened.encryptMetadata).toBe(false);
      expect(text(opened.string(encrypted, 1, 7))).toBe(plain.toString());
      expect(text(opened.stream(encrypted, 901, 0))).toBe(plain.toString());
      expect(opened.stream(encrypted, 1, 0, 'Identity')).toEqual(encrypted);
      expect(opened.string(encode(Buffer.alloc(0)), 1, 1)).toHaveLength(0);
    }
    expect(() => openCrypt(encrypt, id, 'invalid')).toThrow(PasswordNeeded);
  });

  it('tries an explicit owner before falling back to an empty R6 user password', () => {
    const { encrypt } = modern(6, '');
    expect(openCrypt(encrypt, id, 'ownér').owner).toBe(true);
    expect(openCrypt(encrypt, id, 'wrong').owner).toBe(false);
    expect(openCrypt(encrypt, id).owner).toBe(false);
  });

  it('truncates at 127 UTF-8 bytes, even inside a character', () => {
    const prefix = '界'.repeat(42);
    const { encrypt } = modern(5, prefix + 'é');
    expect(openCrypt(encrypt, id, prefix + 'êmore').owner).toBe(false);
    expect(() => openCrypt(encrypt, id, prefix + 'a')).toThrow(PasswordNeeded);
  });

  it('decrypts multi-megabyte streams without modifying the ciphertext', () => {
    const { encrypt, encode } = modern(5, '');
    const plain = Buffer.alloc(4 * 1024 * 1024 + 9, 'A long stream of PDF content. ');
    const encrypted = encode(plain);
    const copy = Buffer.from(encrypted);
    const decoded = openCrypt(encrypt, id).stream(encrypted, 1, 0);
    expect(plain.equals(decoded)).toBe(true);
    expect(encrypted.equals(copy)).toBe(true);
  });

  it.each(['P', 'EncryptMetadata', 'Perms', 'UE'])('detects a damaged %s after authentication', field => {
    const { encrypt } = modern(5, 'read');
    if (field === 'P') encrypt.entries.set(field, -4);
    else if (field === 'EncryptMetadata') encrypt.entries.set(field, false);
    else encrypt.string(field)!.bytes.fill(0);
    expect(() => openCrypt(encrypt, id, 'read')).toThrow(/^crypt: .*Perms/);
  });
});

describe('damaged dictionaries and unsupported features', () => {
  it.each(['O', 'U', 'OE', 'UE', 'Perms'])('rejects a short %s entry', field => {
    const { encrypt } = modern(5, '');
    encrypt.entries.set(field, new PdfString(new Uint8Array(1)));
    expect(() => openCrypt(encrypt, id)).toThrow(/^crypt: invalid/);
  });

  it.each([39, 41, 136, NaN, Infinity, 2 ** 31])('rejects invalid key length %s', length => {
    const encrypt = sample(1);
    encrypt.entries.set('Length', length);
    expect(() => openCrypt(encrypt, id)).toThrow(/^crypt: invalid/);
  });

  it('reports unsupported handlers and versions distinctly', () => {
    const encrypt = sample(0);
    encrypt.entries.set('V', 3);
    expect(() => openCrypt(encrypt, id)).toThrow(/^crypt: .*not supported/);
    encrypt.entries.set('V', 1);
    encrypt.entries.set('Filter', name('Adobe.PubSec'));
    expect(() => openCrypt(encrypt, id)).toThrow(/^crypt: .*not supported/);
  });

  it('does not silently treat an unknown cipher as Identity', () => {
    const { encrypt, filters } = legacy(16);
    filters.entries.set('Main', dict({ CFM: name('Unknown') }));
    expect(() => openCrypt(encrypt, id)).toThrow(/^crypt: .*not supported/);
  });
});

describe('limits and defaults', () => {
  it('bounds legacy identifier hashing and Unicode normalization', () => {
    expect(() => openCrypt(sample(1), new Uint8Array(1024 * 1024 + 1))).toThrow(/^crypt: file identifier/);
    const { encrypt } = modern(5, 'read');
    expect(() => openCrypt(encrypt, id, 'a'.repeat(65537))).toThrow(/^crypt: password/);
  });

  it('uses AESV2 for strings with a default 128-bit key and ignores higher object bits', () => {
    const { encrypt, streamKey } = legacy(16, true);
    encrypt.entries.delete('Length');
    encrypt.entries.delete('EncryptMetadata');
    encrypt.entries.set('StrF', name('Main'));
    const data = Buffer.concat([iv, aes(streamKey, Buffer.from('hello'), iv, true)]);
    const opened = openCrypt(encrypt, id, '€•˘žé');
    expect(text(opened.string(data, 0x11123456, 0xabcd))).toBe('hello');
  });

  it('rejects malformed filter selectors and permissions', () => {
    for (const field of ['StrF', 'StmF', 'EFF', 'P', 'EncryptMetadata']) {
      const { encrypt } = legacy(16);
      encrypt.entries.set(field, new Dict());
      expect(() => openCrypt(encrypt, id)).toThrow(/^crypt: invalid/);
    }
  });
});
