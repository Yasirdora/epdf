// ISO 32000-1 Annex D, Table D.2. All other defined positions match Latin-1.
const special = new Map<string, number>();
function addRange(first: number, characters: string): void {
  for (const character of characters) special.set(character, first++);
}
addRange(0x18, '˘ˇˆ˙˝˛˚˜');
addRange(0x80, '•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž');
special.set('€', 0xa0);

export function pdfPassword(password: string): Uint8Array | undefined {
  const bytes = new Uint8Array(Math.min(32, password.length));
  for (let i = 0; i < bytes.length; i++) {
    const code = password.charCodeAt(i);
    if (code < 0x18 || (code >= 0x20 && code <= 0x7e)
        || (code >= 0xa1 && code <= 0xff && code !== 0xad)) {
      bytes[i] = code;
    } else {
      const value = special.get(password[i]!);
      if (value === undefined) return undefined;
      bytes[i] = value;
    }
  }
  return bytes;
}

// ISO 32000-2 §7.6.4.3.3. The limit applies to bytes, even inside a UTF-8 sequence.
export function unicodePassword(password: string): Uint8Array {
  if (password.length > 65536) throw new Error('crypt: password too long');
  const text = password.replace(/[\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/g, ' ').normalize('NFKC');
  const bytes = new Uint8Array(127 + 3);
  let n = 0;
  for (const character of text) {
    let code = character.codePointAt(0)!;
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 128) {
      bytes[n++] = code;
    } else if (code < 0x800) {
      bytes[n++] = 0xc0 | (code >> 6);
      bytes[n++] = 0x80 | (code & 63);
    } else if (code < 0x10000) {
      bytes[n++] = 0xe0 | (code >> 12);
      bytes[n++] = 0x80 | ((code >> 6) & 63);
      bytes[n++] = 0x80 | (code & 63);
    } else {
      bytes[n++] = 0xf0 | (code >> 18);
      bytes[n++] = 0x80 | ((code >> 12) & 63);
      bytes[n++] = 0x80 | ((code >> 6) & 63);
      bytes[n++] = 0x80 | (code & 63);
    }
    if (n >= 127) return bytes.subarray(0, 127);
  }
  return bytes.subarray(0, n);
}
