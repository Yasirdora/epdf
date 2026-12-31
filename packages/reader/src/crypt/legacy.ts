import { join, matches } from './bytes.js';
import { md5 } from './md5.js';
import { pdfPassword } from './password.js';
import { rc4 } from './rc4.js';

const padding = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

export interface Legacy {
  revision: number;
  length: number;
  permissions: number;
  encryptMetadata: boolean;
  firstId: Uint8Array;
  user: Uint8Array;
  owner: Uint8Array;
}

// ISO 32000-1 §7.6.3.3, Algorithm 2
function fileKey(info: Legacy, padded: Uint8Array): Uint8Array {
  const p = new Uint8Array(4);
  new DataView(p.buffer).setInt32(0, info.permissions, true);
  const suffix = info.encryptMetadata ? new Uint8Array() : new Uint8Array(4).fill(255);
  let key = md5(join(padded, info.owner, p, info.firstId, suffix));
  if (info.revision >= 3) {
    for (let i = 0; i < 50; i++) key = md5(key.subarray(0, info.length));
  }
  return key.subarray(0, info.length);
}

// Algorithms 5 and 7 use the same sequence of keys in opposite orders.
function rounds(key: Uint8Array, data: Uint8Array, reverse: boolean): Uint8Array {
  for (let i = 0; i < 20; i++) {
    const mask = reverse ? 19 - i : i;
    data = rc4(key.map(byte => byte ^ mask), data);
  }
  return data;
}

function recoverUser(info: Legacy, paddedOwner: Uint8Array): Uint8Array {
  let hash = md5(paddedOwner);
  if (info.revision >= 3) {
    for (let i = 0; i < 50; i++) hash = md5(hash);
  }
  const key = hash.subarray(0, info.length);
  return info.revision === 2 ? rc4(key, info.owner) : rounds(key, info.owner, true);
}

function authenticate(info: Legacy, padded: Uint8Array): Uint8Array | undefined {
  const key = fileKey(info, padded);
  if (info.revision === 2) return matches(rc4(key, padding), info.user) ? key : undefined;
  const check = rounds(key, md5(join(padding, info.firstId)), false);
  return matches(check, info.user.subarray(0, 16)) ? key : undefined;
}

export function openLegacy(info: Legacy, password: string) {
  const bytes = pdfPassword(password);
  if (!bytes) return undefined;
  const padded = join(bytes, padding.subarray(0, 32 - bytes.length));
  const ownerKey = authenticate(info, recoverUser(info, padded));
  if (ownerKey) return { key: ownerKey, owner: true };
  const key = authenticate(info, padded);
  return key ? { key, owner: false } : undefined;
}

// ISO 32000-1 §7.6.2, Algorithm 1
export function objectKey(file: Uint8Array, num: number, gen: number, aes: boolean): Uint8Array {
  const suffix = new Uint8Array([num, num >>> 8, num >>> 16, gen, gen >>> 8]);
  const salt = aes ? new Uint8Array([0x73, 0x41, 0x6c, 0x54]) : new Uint8Array();
  return md5(join(file, suffix, salt)).subarray(0, Math.min(file.length + 5, 16));
}
