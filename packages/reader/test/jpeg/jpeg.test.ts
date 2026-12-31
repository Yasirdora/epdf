import { describe, expect, it } from 'vitest';
import { decodeJpeg, readJpegHeader } from '../../src/images/jpeg.js';

function word(n: number): number[] {
  return [n >> 8, n & 255];
}

function segment(code: number, ...body: number[]): number[] {
  return [255, code, ...word(body.length + 2), ...body];
}

function jpeg(...parts: number[][]): Uint8Array {
  return new Uint8Array([255, 0xd8, ...parts.flat(), 255, 0xd9]);
}

function frame(width = 8, height = 8, sampling = [0x11], code = 0xc0, precision = 8): number[] {
  return segment(code, precision, ...word(height), ...word(width), sampling.length,
    ...sampling.flatMap((factor, i) => [i + 1, factor, 0]));
}

function scan(ids = [1], first = 0, last = 63, approximation = 0): number[] {
  return segment(0xda, ids.length, ...ids.flatMap(id => [id, 0]), first, last, approximation);
}

function adobe(transform: number): number[] {
  return segment(0xee, 65, 100, 111, 98, 101, 0, 100, 0, 0, 0, 0, transform);
}

function quantizer(n: number): number[] {
  const values = Array<number>(64).fill(n);
  return n < 256 ? segment(0xdb, 0, ...values) : segment(0xdb, 16, ...values.flatMap(word));
}

function huffman(id: number, length: number, symbols: number[]): number[] {
  const counts = Array<number>(16).fill(0);
  counts[length - 1] = symbols.length;
  return [id, ...counts, ...symbols];
}

const acSymbols = [0, 1, 2, 3, 0x10, 0x11, 0xf0, 0x21];
const dcSymbols = Array.from({ length: 16 }, (_, i) => i);
const codes = segment(0xc4, ...huffman(0, 5, dcSymbols), ...huffman(16, 4, acSymbols));
const tables = [...quantizer(8), ...codes];

function binary(n: number, length: number): string {
  return n.toString(2).padStart(length, '0');
}

function dc(delta: number): string {
  const size = delta ? Math.floor(Math.log2(Math.abs(delta))) + 1 : 0;
  const value = delta < 0 ? delta + (1 << size) - 1 : delta;
  return binary(size, 5) + (size ? binary(value, size) : '');
}

function ac(symbol: number): string {
  return binary(acSymbols.indexOf(symbol), 4);
}

function pack(bits: string): number[] {
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    const byte = parseInt(bits.slice(i, i + 8).padEnd(8, '1'), 2);
    data.push(byte);
    if (byte === 255) data.push(0);
  }
  return data;
}

// With Q[0] = 8, each DC difference is a change in sample level.
function levels(...samples: number[]): number[] {
  return pack(samples.map((n, i) => dc(n - (samples[i - 1] ?? 128)) + ac(0)).join(''));
}

function solid(samples: number[], marker?: number): Uint8Array {
  const ids = samples.map((_, i) => i + 1);
  return jpeg(tables, frame(1, 1, ids.map(() => 0x11)), marker === undefined ? [] : adobe(marker),
    scan(ids), pack(samples.map(n => dc(n - 128) + ac(0)).join('')));
}

describe('JPEG headers and markers', () => {
  it('ignores garbage, fill bytes and marker-like bytes in application data', () => {
    const bytes = new Uint8Array([3, 0xff, 0, 7, ...jpeg(segment(0xe2, 255, 0xd9, 255, 0xc2),
      [0, 9, 255, 255], adobe(0), tables, [17, 255], frame(7, 3), scan(), levels(57))]);
    expect(readJpegHeader(bytes)).toEqual({
      width: 7, height: 3, components: 1, bitsPerComponent: 8, adobeTransform: 0,
    });
    expect(decodeJpeg(bytes).data).toEqual(new Uint8Array(21).fill(57));
  });

  it('reads a frame without tables or a scan, including metadata after SOF', () => {
    expect(readJpegHeader(jpeg(frame(15, 11, [0x11, 0x11, 0x11], 0xc1, 12), adobe(1))))
      .toEqual({ width: 15, height: 11, components: 3, bitsPerComponent: 12, adobeTransform: 1 });
  });

  it('uses DNL after entropy data to resolve height zero', () => {
    const bytes = jpeg(frame(3, 0), tables, scan(), levels(48, 201), segment(0xdc, 0, 9));
    expect(readJpegHeader(bytes)?.height).toBe(9);
    const picture = decodeJpeg(bytes);
    expect(picture.height).toBe(9);
    expect(picture.data).toEqual(new Uint8Array(27).fill(48).fill(201, 24));
  });

  it('distinguishes non-JPEG and incomplete headers', () => {
    for (const bytes of [new Uint8Array(), new Uint8Array([1, 2, 3]), jpeg([255, 0xc0, 0, 20])]) {
      expect(readJpegHeader(bytes)).toBeUndefined();
      expect(() => decodeJpeg(bytes)).toThrow(/^JPEG:/);
    }
  });
});

describe('PDF colour transforms', () => {
  it('defaults to YCbCr and allows either override to keep the samples', () => {
    const values = [100, 160, 100];
    const rgb = [61, 109, 157];
    expect([...decodeJpeg(solid(values)).data]).toEqual(rgb);
    expect([...decodeJpeg(solid(values, 0)).data]).toEqual(values);
    expect([...decodeJpeg(solid(values, 0), 1).data]).toEqual(rgb);
    expect([...decodeJpeg(solid(values, 1), 0).data]).toEqual(values);
  });

  it('preserves all four stored CMYK channels, including Adobe inversion', () => {
    const values = [250, 40, 117, 12];
    expect([...decodeJpeg(solid(values)).data]).toEqual(values);
    expect([...decodeJpeg(solid(values, 0)).data]).toEqual(values);
  });

  it('converts YCCK to stored CMYK and passes K through', () => {
    const values = [100, 160, 100, 76];
    const bytes = solid(values, 2);
    expect([...decodeJpeg(bytes).data]).toEqual([194, 146, 98, 76]);
    expect([...decodeJpeg(bytes, 0).data]).toEqual(values);
    expect([...decodeJpeg(solid(values, 0), 2).data]).toEqual([194, 146, 98, 76]);
  });
});

describe('sampling and precision', () => {
  it('decodes 16-bit Huffman codes and a stuffed FF sample byte', () => {
    const longCodes = segment(0xc4, ...huffman(0, 16, [8]), ...huffman(16, 16, [0]));
    const bytes = jpeg(frame(1, 1), quantizer(1), longCodes, scan(),
      pack('0'.repeat(16) + '11111111' + '0'.repeat(16)));
    expect(decodeJpeg(bytes).data[0]).toBe(160);
  });

  it('handles separate sequential scans and quantizer changes between them', () => {
    const bytes = jpeg(frame(7, 1, [0x21, 0x11, 0x11]), tables,
      scan([2]), levels(50), quantizer(16), scan([1]), levels(120), scan([3]), levels(160));
    expect([...decodeJpeg(bytes, 0).data]).toEqual(Array(7).fill([112, 50, 192]).flat());
  });

  it('uses a triangle across 4:2:2 block boundaries and crops MCU padding', () => {
    const bytes = jpeg(frame(19, 1, [0x21, 0x11, 0x11]), tables, scan([1, 2, 3]),
      pack([0, 0, -80, 0, 0, 0, 100, 0].map(n => dc(n) + ac(0)).join('')));
    const row = decodeJpeg(bytes, 0).data.filter((_, i) => i % 3 === 1);
    expect([...row]).toEqual([...Array(15).fill(48), 73, 123, 148, 148]);
  });

  it('aligns sample centres at a 3:2 ratio on both axes', () => {
    const bytes = jpeg(frame(24, 24, [0x33, 0x22, 0x11]), tables,
      scan([1]), levels(...Array(9).fill(128)), scan([2]), levels(20, 80, 140, 200),
      scan([3]), levels(128));
    const { data } = decodeJpeg(bytes, 0);
    const cb = (x: number, y: number) => data[(y * 24 + x) * 3 + 1];
    expect([cb(0, 0), cb(11, 11), cb(12, 11), cb(11, 12), cb(12, 12), cb(23, 23)])
      .toEqual([20, 50, 90, 130, 170, 200]);
  });

  it('handles a factor of four and a partial last block', () => {
    const bytes = jpeg(frame(35, 1, [0x41, 0x11, 0x11]), tables,
      scan([1]), levels(0, 0, 0, 0, 0), scan([2]), levels(0, 80), scan([3]), levels(0, 0));
    const row = decodeJpeg(bytes, 0).data;
    expect([row[3 * 31 + 1], row[3 * 32 + 1]]).toEqual([30, 50]);
  });

  it('scales extended 12-bit samples and reads 16-bit quantizers', () => {
    const bytes = jpeg(frame(24, 1, [0x11], 0xc1, 12), quantizer(256), codes, scan(),
      pack([-64, 65, 63].map(n => dc(n) + ac(0)).join('')));
    const { data } = decodeJpeg(bytes);
    expect([data[0], data[8], data[16]]).toEqual([0, 130, 255]);
  });
});

describe('progressive scans', () => {
  it('refines negative DC, corrects an AC magnitude and inserts new AC coefficients', () => {
    const bytes = jpeg(frame(8, 8, [0x11], 0xc2), tables,
      scan([1], 0, 0, 1), pack(dc(-2)),
      scan([1], 1, 3, 1), pack(ac(1) + '0' + ac(0)),
      scan([1], 0, 0, 0x10), pack('1'),
      scan([1], 1, 3, 0x10), pack(ac(1) + '11' + ac(1) + '0'));
    const { data } = decodeJpeg(bytes);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const u = (2 * x + 1) * Math.PI / 16;
        const v = (2 * y + 1) * Math.PI / 16;
        const acPart = -3 * Math.cos(u) + Math.cos(v) - Math.cos(2 * v);
        expect(data[y * 8 + x]).toBe(Math.round(125 + Math.SQRT2 * acPart));
      }
    }
  });

  it('consumes correction bits throughout a multi-block EOB run', () => {
    const bytes = jpeg(frame(16, 8, [0x11], 0xc2), tables,
      scan([1], 0, 0), pack(dc(0) + dc(0)),
      scan([1], 1, 1, 1), pack(ac(1) + '1' + ac(1) + '0'),
      scan([1], 1, 1, 0x10), pack(ac(0x10) + '010'));
    const sequential = jpeg(frame(16, 8), tables, scan(),
      pack(dc(0) + ac(2) + '11' + ac(0) + dc(0) + ac(2) + '01' + ac(0)));
    expect(decodeJpeg(bytes).data).toEqual(decodeJpeg(sequential).data);
  });

  it('counts sixteen zeros across an existing coefficient in a refinement scan', () => {
    const bytes = jpeg(frame(8, 8, [0x11], 0xc2), tables,
      scan([1], 0, 0), pack(dc(0)),
      scan([1], 1, 18, 1), pack(ac(1) + '1' + ac(0)),
      scan([1], 1, 18, 0x10), pack(ac(0xf0) + '1' + ac(1) + '0'));
    const sequential = jpeg(frame(), tables, scan(),
      pack(dc(0) + ac(2) + '11' + ac(0xf0) + ac(1) + '0' + ac(0)));
    expect(decodeJpeg(bytes).data).toEqual(decodeJpeg(sequential).data);
  });

  it('matches Pillow on an odd-sized 4:2:0 gradient with restarts', () => {
    const { data } = decodeJpeg(progressive);
    expect(data.length).toBe(reference.length);
    const errors = data.map((n, i) => Math.abs(n - reference[i]!));
    expect(Math.max(...errors)).toBeLessThanOrEqual(6);
    expect(errors.reduce((sum, n) => sum + n, 0) / data.length).toBeLessThan(1);
  });
});

describe('damage and unsupported features', () => {
  const interval = segment(0xdd, 0, 1);

  it('accepts missing EOI and leaves incomplete blocks grey', () => {
    const bytes = jpeg(frame(24, 1), tables, scan(), levels(88, 203, 77));
    expect(decodeJpeg(bytes.subarray(0, -2))).toEqual(decodeJpeg(bytes));
    const short = jpeg(frame(24, 1), tables, scan(), levels(88), [0xff]);
    expect(decodeJpeg(short).data).toEqual(new Uint8Array(24).fill(128).fill(88, 0, 8));
  });

  it('keeps the first progressive scan when a subsequent SOS is cut short', () => {
    const bytes = jpeg(frame(8, 1, [0x11], 0xc2), tables, scan([1], 0, 0),
      pack(dc(24)), scan([1], 1, 63)).subarray(0, -4);
    expect(decodeJpeg(bytes).data).toEqual(new Uint8Array(8).fill(152));
  });

  it('skips damaged entropy data and resets predictors at a restart', () => {
    const bytes = jpeg(frame(24, 1), tables, interval, scan(), levels(25), [255, 0xd0],
      [255, 0, 255, 0, 55, 255, 15, 255, 255, 0xd1], levels(219));
    expect(decodeJpeg(bytes).data).toEqual(new Uint8Array(24).fill(128).fill(25, 0, 8).fill(219, 16));
  });

  it('uses restart numbering when an entire interval is missing', () => {
    const bytes = jpeg(frame(24, 1), tables, interval, scan(), levels(76), [255, 0xd1], levels(31));
    expect(decodeJpeg(bytes).data).toEqual(new Uint8Array(24).fill(128).fill(76, 0, 8).fill(31, 16));
  });

  it('rejects bad dimensions before allocating coefficients', () => {
    for (const header of [frame(0, 1), frame(1, 0), frame(16385, 1), frame(11000, 10000)]) {
      expect(() => decodeJpeg(jpeg(header, tables, scan()))).toThrow(/^JPEG: (missing dimensions|image too large)/);
    }
  });

  it('rejects invalid tables, sampling factors, selectors and repeated scans', () => {
    const badCodes = segment(0xc4, ...huffman(0, 1, [0, 1]));
    for (const bytes of [
      jpeg(frame(), badCodes, scan()),
      jpeg(frame(), quantizer(0), codes, scan()),
      jpeg(frame(), segment(0xdb, 16, 1, 1)),
      jpeg(frame(), scan(), levels(12)),
      jpeg(frame(1, 1, [0x51]), tables, scan()),
      jpeg(frame(), tables, scan([2]), levels(12)),
      jpeg(frame(), tables, scan(), levels(12), scan(), levels(95)),
    ]) {
      expect(() => decodeJpeg(bytes)).toThrow(/^JPEG:/);
    }
  });

  it('reports unsupported frames and transforms explicitly', () => {
    for (const bytes of [
      jpeg(frame(1, 1, [0x11], 0xc3)),
      jpeg(frame(1, 1, [0x11], 0xc9)),
      jpeg(frame(1, 1, [0x11], 0xc5)),
      jpeg(segment(0xde), frame()),
      jpeg(frame(1, 1, [0x11, 0x11])),
      solid([1, 2, 3], 5),
    ]) {
      expect(() => decodeJpeg(bytes)).toThrow(/^JPEG: .*not supported/);
    }
  });

  it('handles truncation at every byte of a progressive image', () => {
    for (let i = 0; i < progressive.length; i++) {
      const bytes = progressive.subarray(0, i);
      readJpegHeader(bytes);
      try {
        const { data } = decodeJpeg(bytes);
        expect(data.length).toBe(reference.length);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/^JPEG:/);
      }
    }
  });

  it('tells that a part is lost when a picture ends too early, and only then', () => {
    const told = (bytes: Uint8Array): boolean => {
      let lost = false;
      decodeJpeg(bytes, undefined, () => (lost = true));
      return lost;
    };
    expect(told(progressive)).toBe(false);
    expect(told(progressive.subarray(0, progressive.length - 2))).toBe(false); // without its last marker
    expect(told(progressive.subarray(0, progressive.length - 40))).toBe(true);
  });
});

// Pillow 11.3, 19 by 17 RGB gradient, quality 93, progressive 4:2:0, restart every MCU row.
const progressive = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAICAgICAQICAgIDAgIDAwYEAwMDAwcFBQQGCAcJCAgHCAgJCg0LCQoMCggI' +
  'Cw8LDA0ODg8OCQsQERAOEQ0ODg7/2wBDAQIDAwMDAwcEBAcOCQgJDg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4O' +
  'Dg4ODg4ODg4ODg4ODg4ODg4ODg7/wgARCAARABMDASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAYFB//EABYB' +
  'AQEBAAAAAAAAAAAAAAAAAAcGBf/dAAQAAv/aAAwDAQACEAMQAAAB4td7F3R5cy6mA0//0Nm7DeErQBp//8QAGRABAQAD' +
  'AQAAAAAAAAAAAAAABAABAiIy/90ABAAD/9oACAEBAAEFAjkjktScf//QOSOSwTn/0Tx7Xx//xAAaEQABBQEAAAAAAAAA' +
  'AAAAAAAAAQQFITFB/90ABAAC/9oACAEDAQE/AYh9gj6j/9CI4Jh//8QAHBEAAgICAwAAAAAAAAAAAAAAAAYCMQEhIjJB' +
  '/9oACAECAQE/AWRmvZJm5Wf/0GT0l2yf/8QAFxABAQEBAAAAAAAAAAAAAAAAAAEhMf/dAAQAA//aAAgBAQAGPwKYmJj/' +
  '0OOJj//RRH//xAAXEAADAQAAAAAAAAAAAAAAAAAAEDFB/9oACAEBAAE/IWiI/9CIinP/0cOH/90ABAAC/9oADAMBAAIA' +
  'AwAAABCsD//QhB//xAAXEQEBAQEAAAAAAAAAAAAAAAAAITFR/9oACAEDAQE/EOhJX//QWb//xAAaEQEAAQUAAAAAAAAA' +
  'AAAAAAAAASFRYaHx/9oACAECAQE/EO+qs7v/0HsS/8QAGxABAAICAwAAAAAAAAAAAAAAADHxUYEBcaH/3QAEAAP/2gAI' +
  'AQEAAT8QrVa0nD//0K9XuPq4f//Riy0eJ//Z', 'base64');

const reference = Buffer.from(
  'ERjkFRvjIB/fJyLXMSPQOyfHQyvBTC25VDC0XTSuZzelcDmeejuUgj+Oi0KLlEaCn0d6pkt0rE5zFR/jGiHhJCXfKyjX' +
  'NSrOPi7FRzHATzS5WTeyYTusaz6ldEGdfkOVhUaNj0mIl02Co054qVJ0sFZyGCjdHivcJi7XLzHRODTHQTe+Szq6Uj2y' +
  'XEGsZUOkbUeedkqXgEyOiVCHklKEmVV8plhyrFtssl5rGTDWHjTXKDfSMjrLOj3CQz+4TEKyVUarXkmmZUyfb0+YeVKR' +
  'g1SIileAk1x8nF51p2FsrmNns2hlGzrSITzRKUDMMkPFO0a8RUm1TkyvV06nYFGiaFSbclmTeVyMg12CjWF8lWR3nmZv' +
  'qWlnsW1itXBgHUPMIUbLKknGM0zCPU64RlCvUFWpWFiiYVqdal2VcmGNfGSGhmZ9jmp4lm1zn29rqnJjsnZctnlcHkvI' +
  'JE7GLVPCNVW8PlezSFqsUV6kWmCcY2OXbGeQdWqKfm2Ahm93kHJymHZtonlnrHtdtH9XuIJWIFTBJle+L1u8OF21QGCr' +
  'SmOlU2ecXGmVZGyQbnCJd3OCgXZ6inlykXxrmn5mo4JfroNWtYhPvItQI164KWG2MWSzOWisQ2qjTW2cV3GUX3OMZ3eH' +
  'b3qAeH15goBxjIJplIZjnolepYxWsY5Ot5FGvpVGJWexKmqxMm6sPHGlRnOcT3aVWXqNYH2FaICAcYJ4eoZyhIlrjoti' +
  'lo9bnpJWp5RPspdGuptBv54/JnGrLHOrNHamPHqfRnyWUH+PWoOJYoWBa4l9c4t1e49shZJmkJVdmJdWoZtRqZ1JtaFC' +
  'vKM8wqg6KHmmLXylNYCgP4KcSYSSUoiKXIuDY457bZF3dJRvfZdnh5tgkZxXmaBSoaRNqqZFtqo+vaw4w7A3KoOjL4Wg' +
  'N4ibP4yWSo6NU5GGXZR9ZZZ2cJpyd51qgaBkiaVbk6dSnKlNpa1Ira9BuLI4wLYzxbkxLIudMY2aOZGVQpSOTZeIVZp+' +
  'X514Z59wcaRseaZlgapeiqxVla9Mn7JGp7VDrrc6urszwb8ux8IqMJSWNJeUPZqQRp2KUJ+AWqN4Yqdxa6lqc6xle69d' +
  'hbJXj7VOl7hHobtAqb47ssE0vcMrw8gmycokMpyQNp+OP6OLSKaEUqh7XKt0ZK9ubbFmdbVffrdYh7pRkb5JmcBBo8M6' +
  'q8c2tMkuv8wnx88hy9MeM6WMOaeMQauHS66AVLF6XbRwZrdqb7lid71dgcBXicJPksVGnshApcs4rc8zuNMuwdMlydcf' +
  'z9wa', 'base64');
