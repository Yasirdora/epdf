import { Dict, Name } from './objects.js';
import { decryptCbc } from './crypt/aes.js';
import { objectKey, openLegacy } from './crypt/legacy.js';
import { openModern } from './crypt/modern.js';
import { rc4 } from './crypt/rc4.js';

export interface Decryptor {
  string(bytes: Uint8Array, num: number, gen: number): Uint8Array;
  /** Pass the stream's Crypt filter name, or the EFF name for an embedded file without Crypt. */
  stream(bytes: Uint8Array, num: number, gen: number, cryptFilter?: string): Uint8Array;
  readonly encryptMetadata: boolean;
  /** True when opened with the owner password. */
  readonly owner: boolean;
  /** The signed 32-bit P entry. */
  readonly permissions: number;
}

export class PasswordNeeded extends Error {
  constructor() {
    super('crypt: password needed');
    this.name = 'PasswordNeeded';
  }
}

function invalid(key: string): never {
  throw new Error('crypt: invalid ' + key + ' entry');
}

function unsupported(feature: string): never {
  throw new Error('crypt: ' + feature + ' not supported');
}

function entry(dict: Dict, name: string, length: number): Uint8Array {
  const bytes = dict.string(name)?.bytes;
  if (!bytes || bytes.length !== length) invalid(name);
  return bytes;
}

function nameOf(dict: Dict, key: string, fallback: string): string {
  const value = dict.get(key);
  if (value === null) return fallback;
  return value instanceof Name ? value.name : invalid(key);
}

function keyLength(dict: Dict, version: number): number {
  const bits = dict.get('Length') ?? (version === 5 ? 256 : version === 4 ? 128 : 40);
  if (typeof bits !== 'number' || !Number.isInteger(bits)) invalid('Length');
  if (version === 5) {
    if (bits !== 256) invalid('Length');
  } else if (bits < 40 || bits > 128 || bits % 8 || (version === 1 && bits !== 40)) {
    invalid('Length');
  }
  return bits / 8;
}

type Method = 'None' | 'V2' | 'AESV2' | 'AESV3';

// ISO 32000-1 §7.6.5 and ISO 32000-2 §7.6.6
function filters(dict: Dict, version: number, length: number) {
  if (version < 4) {
    return {
      strings: 'V2',
      stream(name?: string): Method {
        if (name === undefined) return 'V2';
        if (name === 'Identity') return 'None';
        return unsupported('unknown crypt filter');
      },
    } as const;
  }
  const cf = dict.dict('CF');
  function resolve(name: string): Method {
    if (name === 'Identity') return 'None';
    const filter = cf?.dict(name);
    if (!filter) unsupported('unknown crypt filter');
    const method = nameOf(filter, 'CFM', 'None');
    if (method === 'None') return method;
    const size = filter.get('Length') ?? length;
    if (size !== length && size !== length * 8) unsupported('different crypt filter key length');
    if (version === 4 && method === 'V2') return method;
    if (version === 4 && method === 'AESV2' && length === 16) return method;
    if (version === 5 && method === 'AESV3') return method;
    return unsupported('crypt filter method');
  }

  const strings = resolve(nameOf(dict, 'StrF', 'Identity'));
  const streamName = nameOf(dict, 'StmF', 'Identity');
  const streams = resolve(streamName);
  const embeddedName = nameOf(dict, 'EFF', streamName);
  const embedded = embeddedName === streamName ? streams : resolve(embeddedName);
  function stream(name?: string): Method {
    if (name === undefined || name === streamName) return streams;
    return name === embeddedName ? embedded : resolve(name);
  }
  return { strings, stream } as const;
}

function decrypt(method: Method, file: Uint8Array, bytes: Uint8Array, num: number, gen: number): Uint8Array {
  if (method === 'None') return bytes;
  if (method === 'V2') return rc4(objectKey(file, num, gen, false), bytes);
  if (!bytes.length) return bytes;
  if (bytes.length < 32) throw new Error('crypt: missing AES IV or ciphertext');
  const key = method === 'AESV3' ? file : objectKey(file, num, gen, true);
  // A truncated last block means the preceding complete block has no padding.
  const end = bytes.length - bytes.length % 16;
  return decryptCbc(key, bytes.subarray(0, 16), bytes.subarray(16, end), end === bytes.length);
}

function settings(encrypt: Dict) {
  if (encrypt.name('Filter') !== 'Standard') unsupported('security handler');
  const version = encrypt.number('V');
  const revision = encrypt.number('R');
  if (version === undefined || revision === undefined) invalid('V or R');
  if (!(version === 1 && (revision === 2 || revision === 3)
      || version === 2 && revision === 3
      || version === 4 && revision === 4
      || version === 5 && (revision === 5 || revision === 6))) {
    unsupported('security handler version or revision');
  }

  const length = keyLength(encrypt, version);
  const flags = encrypt.number('P');
  if (flags === undefined || !Number.isInteger(flags) || flags < -0x80000000 || flags > 0xffffffff) {
    invalid('P');
  }
  const permissions = flags | 0;
  const encryptMetadata = version < 4 ? true : encrypt.get('EncryptMetadata') ?? true;
  if (typeof encryptMetadata !== 'boolean') invalid('EncryptMetadata');
  return {
    version, revision, length, permissions, encryptMetadata,
    owner: entry(encrypt, 'O', revision >= 5 ? 48 : 32),
    user: entry(encrypt, 'U', revision >= 5 ? 48 : 32),
  };
}

function credentials(encrypt: Dict, info: ReturnType<typeof settings>, firstId: Uint8Array) {
  if (info.revision >= 5) {
    const modern = {
      ...info, oe: entry(encrypt, 'OE', 32), ue: entry(encrypt, 'UE', 32),
      perms: entry(encrypt, 'Perms', 16),
    };
    return (password: string) => openModern(modern, password);
  }
  if (firstId.length > 1024 * 1024) throw new Error('crypt: file identifier too large');
  const legacy = { ...info, firstId };
  return (password: string) => openLegacy(legacy, password);
}

/** Throws PasswordNeeded when neither the supplied nor the empty password fits. */
export function openCrypt(encrypt: Dict, firstId: Uint8Array, password = ''): Decryptor {
  const info = settings(encrypt);
  const methods = filters(encrypt, info.version, info.length);
  const authenticate = credentials(encrypt, info, firstId);
  const result = authenticate(password) ?? (password ? authenticate('') : undefined);
  if (!result) throw new PasswordNeeded();
  const { key, owner } = result;
  return {
    owner,
    permissions: info.permissions,
    encryptMetadata: info.encryptMetadata,
    string(bytes, num, gen) {
      return decrypt(methods.strings, key, bytes, num, gen);
    },
    stream(bytes, num, gen, cryptFilter) {
      return decrypt(methods.stream(cryptFilter), key, bytes, num, gen);
    },
  };
}
