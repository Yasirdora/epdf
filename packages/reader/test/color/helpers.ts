import { Dict, Name, Stream, type PdfValue } from '../../src/objects.js';

export const name = (n: string) => Name.of(n);
export const read = (s: Stream) => s.raw;

export function dict(entries: Record<string, PdfValue>): Dict {
  const d = new Dict();
  for (const [key, value] of Object.entries(entries)) d.entries.set(key, value);
  return d;
}

export function exponential(n = 1, start = [0], end = [1]): Dict {
  return dict({ FunctionType: 2, Domain: [0, 1], N: n, C0: start, C1: end });
}

export function program(text: string, domain = [0, 1], range = [0, 1]): Stream {
  const d = dict({ FunctionType: 4, Domain: domain, Range: range });
  return new Stream(d, Uint8Array.from(text, c => c.charCodeAt(0)));
}

export class Bits {
  private digits = '';

  write(n: number, width: number): this {
    this.digits += n.toString(2).padStart(width, '0');
    return this;
  }

  align(): this {
    while (this.digits.length % 8) this.digits += '0';
    return this;
  }

  bytes(): Uint8Array {
    const groups = this.align().digits.match(/.{8}/g) ?? [];
    return Uint8Array.from(groups, group => parseInt(group, 2));
  }
}
