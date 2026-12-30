import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { aesEcb, decryptCbc, encryptCbc } from '../../src/crypt/aes.js';
import { md5 } from '../../src/crypt/md5.js';
import { rc4 } from '../../src/crypt/rc4.js';
import { sha256 } from '../../src/crypt/sha256.js';
import { sha384, sha512 } from '../../src/crypt/sha512.js';

const hex = (text: string) => new Uint8Array(Buffer.from(text, 'hex'));

describe('RFC 1321 and FIPS 180-4', () => {
  it.each([
    [md5, '', 'd41d8cd98f00b204e9800998ecf8427e'],
    [md5, 'abc', '900150983cd24fb0d6963f7d28e17f72'],
    [md5, 'message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    [sha256, 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [sha384, 'abc', 'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded163'
      + '1a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7'],
    [sha512, 'abc', 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a'
      + '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'],
  ] as const)('%s of "%s"', (hash, text, expected) => {
    expect(hash(Buffer.from(text))).toEqual(hex(expected));
  });

  for (const [name, hash] of Object.entries({ md5, sha256, sha384, sha512 })) {
    it(name + ' handles padding boundaries and multiple blocks', () => {
      for (const n of [0, 1, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129, 4097]) {
        const input = Uint8Array.from({ length: n }, (_, i) => i * 37);
        expect(hash(input)).toEqual(new Uint8Array(createHash(name).update(input).digest()));
      }
    });
  }
});

describe('RFC 6229 §2', () => {
  it.each([
    ['0102030405', 0, 'b2396305f03dc027ccc3524a0a1118a8'],
    ['0102030405', 256, '1cfcf62b03eddb641d77dfcf7f8d8c93'],
    ['0102030405060708090a0b0c0d0e0f10', 0, '9ac7cc9a609d1ef7b2932899cde41b97'],
  ] as const)('RC4 key %s at offset %d', (key, offset, expected) => {
    expect(rc4(hex(key), new Uint8Array(offset + 16)).subarray(offset)).toEqual(hex(expected));
  });
});

describe('FIPS 197', () => {
  it.each([
    ['000102030405060708090a0b0c0d0e0f', '69c4e0d86a7b0430d8cdb78070b4c55a'],
    ['000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', '8ea2b7ca516745bfeafc49904b496089'],
  ])('AES block with key %s', (key, encrypted) => {
    const plain = hex('00112233445566778899aabbccddeeff');
    expect(aesEcb(hex(key), plain, false)).toEqual(hex(encrypted));
    expect(aesEcb(hex(key), hex(encrypted), true)).toEqual(plain);
  });
});

describe('SP 800-38A Appendix F.2', () => {
  const iv = hex('000102030405060708090a0b0c0d0e0f');
  const plain = hex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51'
    + '30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710');

  it.each([
    ['2b7e151628aed2a6abf7158809cf4f3c',
      '7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2'
      + '73bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7'],
    ['603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4',
      'f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d'
      + '39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b'],
  ])('CBC with key %s', (key, encrypted) => {
    expect(encryptCbc(hex(key), iv, plain)).toEqual(hex(encrypted));
    expect(decryptCbc(hex(key), iv, hex(encrypted))).toEqual(plain);
  });

  it('adds a full padding block when aligned and respects subarray offsets', () => {
    const key = plain.subarray(7, 23);
    for (let n = 0; n <= 32; n++) {
      const data = plain.subarray(3, n + 3);
      const encrypted = encryptCbc(key, iv, data, true);
      expect(encrypted.length).toBe(n + 16 - n % 16);
      expect(decryptCbc(key, iv, encrypted, true)).toEqual(data);
    }
  });

  it('keeps every byte on bad padding', () => {
    for (const last of [0, 2, 17, 255]) {
      const data = new Uint8Array(16);
      data[15] = last;
      expect(decryptCbc(iv, iv, encryptCbc(iv, iv, data), true)).toEqual(data);
    }
  });

  it('rejects invalid key, IV and block sizes', () => {
    expect(() => rc4(new Uint8Array(), plain)).toThrow(/^crypt:/);
    expect(() => aesEcb(plain, iv, false)).toThrow(/^crypt:/);
    expect(() => decryptCbc(iv, plain, iv)).toThrow(/^crypt:/);
    expect(() => encryptCbc(iv, iv, plain.subarray(1))).toThrow(/^crypt:/);
  });
});
