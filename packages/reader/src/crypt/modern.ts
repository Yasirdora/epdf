import { aesEcb, decryptCbc, encryptCbc } from './aes.js';
import { join, matches } from './bytes.js';
import { unicodePassword } from './password.js';
import { sha256 } from './sha256.js';
import { sha384, sha512 } from './sha512.js';

export interface Modern {
  revision: number;
  permissions: number;
  encryptMetadata: boolean;
  owner: Uint8Array;
  user: Uint8Array;
  oe: Uint8Array;
  ue: Uint8Array;
  perms: Uint8Array;
}

// ISO 32000-2 §7.6.4.3.4, Algorithm 2.B
function strengthen(password: Uint8Array, hash: Uint8Array, user: Uint8Array): Uint8Array {
  // The last byte cannot exceed 255, so round 287 always terminates.
  for (let round = 1; round <= 287; round++) {
    const unit = join(password, hash, user);
    const input = new Uint8Array(unit.length * 64);
    for (let i = 0; i < input.length; i += unit.length) input.set(unit, i);
    const encrypted = encryptCbc(hash.subarray(0, 16), hash.subarray(16, 32), input);
    // 256 is congruent to 1 modulo 3.
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += encrypted[i]!;
    const digest = sum % 3 === 0 ? sha256 : sum % 3 === 1 ? sha384 : sha512;
    hash = digest(encrypted);
    if (round >= 64 && encrypted[encrypted.length - 1]! <= round - 32) break;
  }
  return hash.subarray(0, 32);
}

// ISO 32000-2 §7.6.4.4.12, Algorithm 13
function validate(info: Modern, key: Uint8Array): void {
  const bytes = aesEcb(key, info.perms, true);
  const view = new DataView(bytes.buffer);
  if (view.getInt32(0, true) !== info.permissions || view.getInt32(4, true) !== -1
      || bytes[8] !== (info.encryptMetadata ? 0x54 : 0x46)
      || bytes[9] !== 0x61 || bytes[10] !== 0x64 || bytes[11] !== 0x62) {
    throw new Error('crypt: inconsistent Perms entry');
  }
}

// Algorithm 2.A. Revision 5 uses the initial SHA-256 digest directly.
export function openModern(info: Modern, password: string) {
  const bytes = unicodePassword(password);
  for (const owner of [true, false]) {
    const entry = owner ? info.owner : info.user;
    const user = owner ? info.user : new Uint8Array();
    function derive(offset: number): Uint8Array {
      const hash = sha256(join(bytes, entry.subarray(offset, offset + 8), user));
      return info.revision === 5 ? hash : strengthen(bytes, hash, user);
    }
    if (!matches(derive(32), entry.subarray(0, 32))) continue;
    const key = decryptCbc(derive(40), new Uint8Array(16), owner ? info.oe : info.ue);
    validate(info, key);
    return { key, owner };
  }
  return undefined;
}
