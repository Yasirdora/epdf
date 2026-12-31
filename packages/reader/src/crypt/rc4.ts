import { checkSize } from './bytes.js';

export function rc4(key: Uint8Array, input: Uint8Array): Uint8Array {
  if (!key.length || key.length > 256) throw new Error('crypt: invalid RC4 key length');
  checkSize(input.length);
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i++) box[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    const value = box[i]!;
    j = (j + value + key[i % key.length]!) & 255;
    box[i] = box[j]!;
    box[j] = value;
  }

  const output = new Uint8Array(input.length);
  j = 0;
  for (let n = 0; n < input.length; n++) {
    const i = (n + 1) & 255;
    const value = box[i]!;
    j = (j + value) & 255;
    box[i] = box[j]!;
    box[j] = value;
    output[n] = input[n]! ^ box[(value + box[i]!) & 255]!;
  }
  return output;
}
