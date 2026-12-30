import { expect, test } from 'vitest';
import { decodeCcitt } from '../../src/images/ccitt.js';

function pack(bits: string): Uint8Array {
  return Uint8Array.from(bits.padEnd(Math.ceil(bits.length / 8) * 8, '0').match(/.{8}/g) ?? [],
    part => parseInt(part, 2));
}

const eol = '000000000001';
const white = '00110101 000111 0111 1000 1011 1100 1110 1111 10011'.split(' ');
const black = '0000110111 010 11 10 011 0011 0010 00011 000101'.split(' ');

// T.6 encoder using horizontal pairs. The last black run may be empty.
export function group4(rows: string[]): Uint8Array {
  let bits = '';
  for (const row of rows) {
    for (const pair of row.match(/0+1*|1+/g)!) {
      const w = pair.indexOf('1') < 0 ? pair.length : pair.indexOf('1');
      bits += '001' + white[w]! + black[pair.length - w]!;
    }
  }
  return pack(bits + eol + eol);
}

for (const [k, sample] of [
  [0, 'ABHTp06dOnTp06dOnABNe+++++0AD1110OADbm5vAATUzmc3ABNQ1QAfHoNw'],
  [-1, 'I6Loui6Loui6Loui6LoEFUVFRUVFRUbEEFYglCTDEjsZNTUMHiIZ8Z0HABAB'],
] as const) {
  test('libtiff strip K=' + k, () => {
    const result = decodeCcitt(Buffer.from(sample, 'base64'), { k, columns: 37, blackIs1: true });
    expect(Buffer.from(result).toString('hex')).toBe('4924924920c30c30c3080381c0e0700f00f00f00f801f003e0fffffffff801fc000fe0');
  });
}

test('all eight-pixel rows round trip', () => {
  const rows = Array.from({ length: 256 }, (_, i) => i.toString(2).padStart(8, '0'));
  expect(decodeCcitt(group4(rows), { k: -1, columns: 8 })).toEqual(Uint8Array.from(rows, (_, i) => i ^ 255));
});

test('mixed lines with fill, vertical and pass modes, tagged RTC', () => {
  const bits = '000' + eol + '1' + white[2] + black[3] + white[3] +
    eol + '0111' + eol + '000011' + (eol + '1').repeat(6);
  expect([...decodeCcitt(pack(bits), { columns: 8, k: 3, endOfLine: true })]).toEqual([199, 199, 255]);
});

test('byte aligned lines without EOL', () => {
  expect([...decodeCcitt(pack('1011000010110000'), { columns: 4, encodedByteAlign: true })]).toEqual([255, 255]);
});

test('long black and white runs use make-up plus terminating codes', () => {
  const bits = '000000011111' + '11011' + white[0] + '00000001000' + '0000001111' + black[0];
  const result = decodeCcitt(pack(bits), { columns: 2624 + 1856, blackIs1: true });
  expect(result).toEqual(new Uint8Array(560).fill(255, 328));
});

test('damaged row is replaced by previous line and decoder finds next EOL', () => {
  const bits = eol + white[0] + black[8] + eol + '00000000101' + eol + white[8] + eol.repeat(6);
  expect([...decodeCcitt(pack(bits), { columns: 8, endOfLine: true, damagedRowsBeforeError: 1 })]).toEqual([0, 0, 255]);
});

test('Rows applies without EndOfBlock, even in the middle of a byte', () => {
  expect([...decodeCcitt(pack('11111111'), { k: -1, columns: 7, rows: 2, endOfBlock: false })]).toEqual([255, 255]);
});

test('invalid codes and sizes fail explicitly', () => {
  expect(() => decodeCcitt(pack('0000001'), { k: -1 })).toThrow(/^CCITT: .*not supported/);
  expect(() => decodeCcitt(pack('00000000'), {})).toThrow(/^CCITT:/);
  expect(() => decodeCcitt(pack('1'), { columns: 10001, rows: 10000 })).toThrow(/^CCITT:/);
});

test('two consecutive errors substitute the last good line, then white', () => {
  const bad = '00000000101';
  const bits = eol + white[0] + black[8] + eol + bad + eol + bad + eol + white[8] + eol.repeat(6);
  const options = { columns: 8, endOfLine: true, damagedRowsBeforeError: 2 };
  expect([...decodeCcitt(pack(bits), options)]).toEqual([0, 0, 255, 255]);
  expect(() => decodeCcitt(pack(bits), { ...options, damagedRowsBeforeError: 1 })).toThrow(/^CCITT:/);
});

test('EOL fill may align the start of the next run', () => {
  const bits = '0000' + eol + white[8] + '0000000' + eol + white[8] + eol;
  const options = { columns: 8, rows: 3, endOfLine: true, encodedByteAlign: true, endOfBlock: false };
  expect([...decodeCcitt(pack(bits), options)]).toEqual([255, 255]);
});

test('Group 4 at A4 scan dimensions', () => {
  const width = 4960;
  const height = 7016;
  // Alternate 8 white and 8 black pixels, followed by identical lines in vertical mode.
  const pairs = width / 16;
  const first = ('001' + white[8] + black[8]).repeat(pairs);
  const data = pack(first + '1'.repeat(2 * pairs * (height - 1)) + eol + eol);
  const output = decodeCcitt(data, { columns: width, k: -1, blackIs1: true });
  expect(output.length).toBe(width / 8 * height);
  expect(output.every((v, i) => v === (i % 2 ? 255 : 0))).toBe(true);
});
