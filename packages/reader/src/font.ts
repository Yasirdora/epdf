/**
 * The fonts of a page (ISO 32000-2, 9.5 to 9.10): bytes of a string to glyphs
 * with their widths. A glyph is an outline of the embedded font, a small page
 * of its own (Type 3), or, when nothing is embedded, text for a font of the system.
 */
import { STANDARD_FONTS, getFontMetrics, type StandardFontName } from '@epdf/core';
import { CMap } from './cmap.js';
import * as encodings from './encodings.js';
import { openFont, type FontProgram } from './fonts/index.js';
import { type Matrix, toMatrix } from './matrix.js';
import { Dict, Name, Stream, latin1Bytes, type PdfValue } from './objects.js';

export interface Glyph {
  /** thousandths of the font size (Type 3: units of its own matrix) */
  width: number;
  /** a one-byte code 32: word spacing applies */
  space: boolean;
  gid?: number;
  proc?: Stream;
  /** what it means, as far as the file says */
  text: string;
  /** the letter to draw when the font isn't in the file: what the encoding names, which can differ from what the text means */
  sign?: string;
  /** vertical writing: the way from the horizontal origin to the vertical one, and the advance downwards */
  vertical?: { x: number; y: number; advance: number };
}

export interface SystemFont {
  family: string;
  /** one of the fonts every reader has: its letters keep their shape if the file's widths are plainly wrong */
  common: boolean;
  bold: boolean;
  italic: boolean;
}

export interface Font {
  readonly name: string;
  readonly vertical: boolean;
  readonly program: FontProgram | undefined;
  /** drawn with this font of the system when there is no program */
  readonly system: SystemFont;
  /** Type 3 only */
  readonly type3: { matrix: Matrix; resources: Dict | undefined } | undefined;
  glyphs(bytes: Uint8Array): Glyph[];
}

type Read = (stream: Stream) => Uint8Array;
/** Told about everything that can't be shown as the file wants it. */
export type Report = (problem: string) => void;

export function makeFont(dict: Dict, read: Read, report: Report): Font {
  const subtype = dict.name('Subtype');
  if (subtype === 'Type0') return new CompositeFont(dict, read, report);
  return new SimpleFont(dict, read, report);
}

function openProgram(descriptor: Dict | undefined, name: string, read: Read, report: Report): FontProgram | undefined {
  const stream = descriptor?.stream('FontFile') ?? descriptor?.stream('FontFile2') ?? descriptor?.stream('FontFile3');
  if (!stream) return undefined;
  try {
    return openFont(read(stream));
  } catch (error) {
    report(`the font ${name} can't be read (${error instanceof Error ? error.message : 'unknown'})`);
    return undefined;
  }
}

/** "ComicSansMS,Bold" is "Comic Sans MS" to a browser. */
function familyOf(name: string): string {
  return name
    .replace(/[,-].*$/, '')
    .replace(/(PS)?MT$/, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** "ABCDEF+Arial-BoldMT" names a subset of Arial Bold. */
function systemFont(name: string, descriptor: Dict | undefined): SystemFont {
  const plain = name.replace(/^[A-Z]{6}\+/, '');
  const flags = descriptor?.number('Flags') ?? 0;
  const fixed = /courier|mono|consol|typewriter/i.test(plain) || (flags & 1) !== 0;
  const serif = /times|serif|roman|georgia|garamond|palatino|book|minion|cambria|century/i.test(plain) && !/sans/i.test(plain);
  const family = fixed ? '"Courier New", Courier, "Liberation Mono", monospace'
    : serif || (!/arial|helvetica|sans|verdana|calibri|tahoma/i.test(plain) && (flags & 2) !== 0) ? '"Times New Roman", Times, "Liberation Serif", serif'
    : 'Arial, Helvetica, "Liberation Sans", sans-serif';
  return {
    // The font itself may be on this device; the rest are look-alikes.
    family: `"${familyOf(plain)}", ${family}`,
    common: /^(Arial|Helvetica|Times|TimesNewRoman|Courier|CourierNew)(PS)?(MT)?([,-]|$)/.test(plain),
    bold: /bold|black|heavy|demi/i.test(plain) || (flags & 0x40000) !== 0 || (descriptor?.number('FontWeight') ?? 400) >= 600,
    italic: /italic|oblique/i.test(plain) || (flags & 64) !== 0,
  };
}

/** Names of fonts that came with the systems of East Asia, and the encoding their codes are in. */
const EASTERN: ReadonlyArray<readonly [encoding: string, names: RegExp]> = [
  ['gbk', /[宋黑楷仿隶圆魏]|华文|方正|SimSun|SimHei|SimKai|FangSong|KaiTi/i],
  ['big5', /明體|標楷|正黑|MingLiU|DFKai/i],
  ['shift_jis', /明朝|ゴシック|ＭＳ|MS-?P?(Gothic|Mincho)/i],
  ['euc-kr', /바탕|돋움|굴림|궁서|Batang|Dotum|Gulim|Gungsuh/i],
];

/** The name itself is written in the encoding, or in Latin letters. */
function easternDecoder(name: string): TextDecoder | undefined {
  const bytes = latin1Bytes(name);
  for (const [encoding, names] of EASTERN) {
    try {
      const decoder = new TextDecoder(encoding);
      if (names.test(name) || (/[\x80-\xff]/.test(name) && names.test(decoder.decode(bytes)))) return decoder;
    } catch {
      // This place knows no encoding of East Asia; the letters are drawn as the file names them.
    }
  }
  return undefined;
}

function toUnicode(dict: Dict, read: Read): CMap | undefined {
  const stream = dict.stream('ToUnicode');
  if (!stream) return undefined;
  try {
    return CMap.parse(read(stream), () => undefined);
  } catch {
    return undefined;
  }
}

/** Letters whose name says nothing: private codes and "g12". */
const textOfName = (name: string | undefined): string => {
  const code = name ? encodings.unicodeOfGlyphName(name) : undefined;
  return code === undefined ? '' : String.fromCodePoint(code);
};

/** A space, or a code that stands for nothing: no drawing is expected. */
const isBlank = (name: string | undefined, text: string): boolean => !name || name === '.notdef' || /space$/.test(name) || (text !== '' && !/\S/.test(text));

class SimpleFont implements Font {
  readonly name: string;
  readonly vertical = false;
  readonly program: FontProgram | undefined;
  readonly system: SystemFont;
  readonly type3: Font['type3'];
  private readonly cache: Array<Glyph | undefined> = [];
  private readonly names: Array<string | undefined>;
  private readonly named: boolean;
  private readonly symbolic: boolean;
  private readonly widths: PdfValue[];
  private readonly first: number;
  private readonly missing: number;
  private readonly standard: StandardFontName | undefined;
  private readonly unicode: CMap | undefined;
  private readonly procs: Dict | undefined;
  /** codes of one or two bytes in an encoding of East Asia, which the file doesn't mention */
  private readonly eastern: TextDecoder | undefined;

  constructor(dict: Dict, read: Read, private readonly report: Report) {
    const descriptor = dict.dict('FontDescriptor');
    const name = dict.name('BaseFont') ?? dict.name('Name') ?? 'without a name';
    this.symbolic = ((descriptor?.number('Flags') ?? 0) & 4) !== 0;
    if (dict.name('Subtype') === 'Type3') {
      this.type3 = { matrix: toMatrix(dict.numbers('FontMatrix') ?? [0.001, 0, 0, 0.001, 0, 0]), resources: dict.dict('Resources') };
      this.procs = dict.dict('CharProcs');
    }
    this.program = this.type3 ? undefined : openProgram(descriptor, name, read, report);
    this.unicode = toUnicode(dict, read);
    this.eastern = this.program || this.type3 || this.unicode ? undefined : easternDecoder(name);
    // With its real name the font may even be on this device.
    this.name = this.eastern && /[\x80-\xff]/.test(name) ? this.eastern.decode(latin1Bytes(name)) : name;
    this.system = systemFont(this.name, descriptor);
    this.standard = standardName(this.name);
    this.widths = dict.array('Widths') ?? [];
    this.first = dict.number('FirstChar') ?? 0;
    this.missing = descriptor?.number('MissingWidth') ?? 0;
    const encoding = dict.get('Encoding');
    const base = encoding instanceof Name ? encoding.name : encoding instanceof Dict ? encoding.name('BaseEncoding') : undefined;
    this.named = base !== undefined || (encoding instanceof Dict && encoding.has('Differences'));
    this.names = this.baseNames(base);
    if (encoding instanceof Dict) {
      let code = 0;
      for (const item of encoding.array('Differences') ?? []) {
        if (typeof item === 'number') code = item;
        else if (item instanceof Name) this.names[code++] = item.name;
      }
    }
  }

  private baseNames(base: string | undefined): Array<string | undefined> {
    const table = base === 'WinAnsiEncoding' ? encodings.WinAnsiEncoding : base === 'MacRomanEncoding' ? encodings.MacRomanEncoding
      : base === 'MacExpertEncoding' ? encodings.MacExpertEncoding : base === 'StandardEncoding' ? encodings.StandardEncoding : undefined;
    if (table) return table.map((name) => name || undefined);
    if (this.standard === 'Symbol') return encodings.SymbolEncoding.map((name) => name || undefined);
    if (this.standard === 'ZapfDingbats') return encodings.ZapfDingbatsEncoding.map((name) => name || undefined);
    // Without a base the font's own encoding counts; that is looked up glyph by glyph.
    return this.program ? new Array<string | undefined>(256).fill(undefined) : encodings.StandardEncoding.map((name) => name || undefined);
  }

  glyphs(bytes: Uint8Array): Glyph[] {
    if (this.eastern) return this.easternGlyphs(bytes, this.eastern);
    const all: Glyph[] = [];
    for (const code of bytes) all.push((this.cache[code] ??= this.glyph(code)));
    return all;
  }

  /**
   * Old programs of China, Japan and Korea named a font of their system as if it
   * had 256 signs and wrote two of its codes for one letter. Taken by the
   * encoding the file names, they would come out as rows of accented letters.
   */
  private easternGlyphs(bytes: Uint8Array, decoder: TextDecoder): Glyph[] {
    const all: Glyph[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const code = bytes[i]!;
      const pair = code > 0x80 && i + 1 < bytes.length ? decoder.decode(bytes.subarray(i, i + 2)) : '';
      if (pair.length !== 1 || pair === '\ufffd') {
        all.push((this.cache[code] ??= this.glyph(code)));
        continue;
      }
      this.report(`the font ${this.name} isn't in the file; its codes are read as ${decoder.encoding}`);
      all.push({ width: this.width(code, undefined) + this.width(bytes[++i]!, undefined), space: false, text: pair });
    }
    return all;
  }

  private glyph(code: number): Glyph {
    const name = this.names[code];
    const sign = textOfName(name);
    const text = this.unicode?.texts.get(code) ?? sign;
    const glyph: Glyph = { width: this.width(code, name), space: code === 32, text, ...(sign ? { sign } : {}) };
    if (this.type3) {
      const proc = name ? this.procs?.stream(name) : undefined;
      if (proc) glyph.proc = proc;
      else if (glyph.width > 0 && !isBlank(name, text)) this.report(`the font ${this.name} has no drawing for one of its signs`);
    } else if (this.program) {
      glyph.gid = this.program.kind === 'truetype' ? this.trueTypeGlyph(this.program, code, name) : this.namedGlyph(this.program, code, name);
      if (!text) glyph.text = textOfName(this.program.nameOf(glyph.gid));
      // The widths are required; where they are left out all the same, the font knows them.
      if (!this.widths.length && !this.standard) glyph.width = (this.program.advance(glyph.gid) ?? 0) * this.program.matrix[0] * 1000 || glyph.width;
    } else if (!text && name && name !== '.notdef') this.report(`the font ${this.name} isn't in the file and its sign "${name}" is unknown`);
    else if (!text && !name && glyph.width > 0) this.report(`the font ${this.name} isn't in the file, and the file doesn't say which signs it means`);
    // A font of signs with an order of its own, and nothing that tells it: ordinary letters are all that can be drawn.
    else if (this.symbolic && !this.named && !this.standard && !this.unicode) this.report(`the font ${this.name} isn't in the file and has signs of its own; ordinary letters are drawn for them`);
    return glyph;
  }

  private namedGlyph(program: FontProgram, code: number, name: string | undefined): number {
    if (name) {
      const gid = program.byName(name);
      if (gid || name === '.notdef') return gid;
      const other = encodings.unicodeOfGlyphName(name);
      const known = other === undefined ? undefined : encodings.glyphNameOfUnicode(other);
      const second = known ? program.byName(known) : 0;
      if (second) return second;
    }
    return program.builtIn(code);
  }

  /** 9.6.5.4, with the steps in the order that shows most files right. */
  private trueTypeGlyph(program: FontProgram, code: number, name: string | undefined): number {
    if (this.named && name && !(this.symbolic && program.hasSymbolCmap)) {
      const unicode = encodings.unicodeOfGlyphName(name);
      const gid = (unicode !== undefined && program.byUnicode(unicode)) || macGlyph(program, name) || program.byName(name);
      if (gid) return gid;
      const number = /^(?:g|glyph|gid|cid)(\d+)$/i.exec(name);
      if (number && Number(number[1]) < program.glyphCount) return Number(number[1]);
    }
    return program.bySymbolCode(code) || program.byMacCode(code) || program.byUnicode(code) || (name ? program.byName(name) : 0);
  }

  private width(code: number, name: string | undefined): number {
    const given = this.widths[code - this.first];
    if (typeof given === 'number') return given;
    if (this.standard && !this.widths.length) {
      const metrics = getFontMetrics(this.standard);
      if (!metrics.isLatin) {
        // Symbol and ZapfDingbats: the width belongs to the sign, wherever an encoding puts it.
        const table = this.standard === 'Symbol' ? encodings.SymbolEncoding : encodings.ZapfDingbatsEncoding;
        const own = name ? table.indexOf(name) : -1;
        return metrics.widthOfByte(own < 0 ? code : own);
      }
      const unicode = name ? encodings.unicodeOfGlyphName(name) : undefined;
      try {
        return metrics.widthOf(unicode === undefined ? ' ' : String.fromCodePoint(unicode));
      } catch {
        return this.missing;
      }
    }
    return this.missing;
  }
}

function macGlyph(program: FontProgram, name: string): number {
  const code = encodings.MacRomanEncoding.indexOf(name);
  return code < 0 ? 0 : program.byMacCode(code);
}

function standardName(name: string): StandardFontName | undefined {
  const plain = name.replace(/^[A-Z]{6}\+/, '');
  if ((STANDARD_FONTS as readonly string[]).includes(plain)) return plain as StandardFontName;
  const bold = /bold/i.test(plain);
  const italic = /italic|oblique/i.test(plain);
  if (/^(arial|helvetica)/i.test(plain) && !/narrow|black/i.test(plain)) return `Helvetica${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}` as StandardFontName;
  if (/^courier/i.test(plain)) return `Courier${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}` as StandardFontName;
  if (/^times/i.test(plain)) return (bold || italic ? `Times-${bold ? 'Bold' : ''}${italic ? 'Italic' : ''}` : 'Times-Roman') as StandardFontName;
  if (/^symbol/i.test(plain)) return 'Symbol';
  return undefined;
}

const inRange = <T>(ranges: Array<[first: number, last: number, value: T]>, cid: number): T | undefined => ranges.find(([first, last]) => cid >= first && cid <= last)?.[2];
const listOf = (value: PdfValue): PdfValue[] => (Array.isArray(value) ? value : []);

class CompositeFont implements Font {
  readonly name: string;
  readonly vertical: boolean;
  readonly program: FontProgram | undefined;
  readonly system: SystemFont;
  readonly type3 = undefined;
  private readonly map: CMap;
  private readonly unicode: CMap | undefined;
  private readonly widths = new Map<number, number>();
  private readonly widthRanges: Array<[first: number, last: number, width: number]> = [];
  private readonly verticals = new Map<number, [number, number, number]>();
  private readonly verticalRanges: Array<[first: number, last: number, metrics: [number, number, number]]> = [];
  private readonly standardWidth: number;
  private readonly standardVertical: readonly [number, number];
  private readonly gids: Uint8Array | undefined;
  private readonly cache = new Map<number, Glyph>();
  private readonly outlinesByCid: boolean;

  constructor(dict: Dict, read: Read, private readonly report: Report) {
    const inner = dict.array('DescendantFonts')?.[0];
    const own = inner instanceof Dict ? inner : new Dict();
    const descriptor = own.dict('FontDescriptor');
    this.name = dict.name('BaseFont') ?? own.name('BaseFont') ?? 'without a name';
    this.program = openProgram(descriptor, this.name, read, report);
    this.system = systemFont(this.name, descriptor);
    this.map = this.encoding(dict.get('Encoding'), read);
    this.vertical = this.map.vertical;
    this.unicode = toUnicode(dict, read);
    this.standardWidth = own.number('DW') ?? 1000;
    const vertical = own.numbers('DW2');
    this.standardVertical = [vertical?.[0] ?? 880, vertical?.[1] ?? -1000];
    this.readWidths(listOf(own.value('W')));
    this.readVerticals(listOf(own.value('W2')));
    const gids = own.stream('CIDToGIDMap');
    this.gids = gids ? read(gids) : undefined;
    this.outlinesByCid = this.program?.kind === 'cff' && this.program.isCid;
  }

  private encoding(value: PdfValue, read: Read): CMap {
    if (value instanceof Stream) {
      const use = value.dict.name('UseCMap');
      const map = CMap.parse(read(value), (name) => this.predefined(name));
      if (use && !map.ranges.length && !map.singles.size) map.ranges.push(...(this.predefined(use)?.ranges ?? []));
      if (value.dict.number('WMode') === 1) map.vertical = true;
      return map;
    }
    const name = value instanceof Name ? value.name : 'Identity-H';
    return this.predefined(name) ?? CMap.identity(name.endsWith('V'));
  }

  private predefined(name: string): CMap | undefined {
    if (name === 'Identity-H' || name === 'Identity-V') return CMap.identity(name.endsWith('V'));
    this.report(`the character map ${name} is not supported`);
    return undefined;
  }

  /** `c [w1 w2 …]` and `first last w` in one list (9.7.4.3). */
  private readWidths(list: PdfValue[]): void {
    for (let i = 0; i < list.length;) {
      const first = list[i];
      const second = list[i + 1];
      if (typeof first !== 'number') return;
      if (Array.isArray(second)) {
        second.forEach((width, k) => typeof width === 'number' && this.widths.set(first + k, width));
        i += 2;
      } else {
        const width = list[i + 2];
        if (typeof second !== 'number' || typeof width !== 'number') return;
        this.widthRanges.push([first, second, width]);
        i += 3;
      }
    }
  }

  private readVerticals(list: PdfValue[]): void {
    for (let i = 0; i < list.length;) {
      const first = list[i];
      const second = list[i + 1];
      if (typeof first !== 'number') return;
      if (Array.isArray(second)) {
        for (let k = 0; k + 2 < second.length; k += 3) this.verticals.set(first + k / 3, second.slice(k, k + 3) as [number, number, number]);
        i += 2;
      } else {
        if (typeof second !== 'number') return;
        this.verticalRanges.push([first, second, list.slice(i + 2, i + 5) as [number, number, number]]);
        i += 5;
      }
    }
  }

  glyphs(bytes: Uint8Array): Glyph[] {
    const all: Glyph[] = [];
    for (let at = 0; at < bytes.length;) {
      const { code, length } = this.map.read(bytes, at);
      at += length;
      const key = code * 8 + length;
      let glyph = this.cache.get(key);
      if (!glyph) this.cache.set(key, (glyph = this.glyph(code, length)));
      all.push(glyph);
    }
    return all;
  }

  private glyph(code: number, length: number): Glyph {
    const cid = this.map.cid(code) ?? 0;
    const width = this.widths.get(cid) ?? inRange(this.widthRanges, cid) ?? this.standardWidth;
    const glyph: Glyph = { width, space: length === 1 && code === 32, text: this.unicode?.texts.get(code) ?? '' };
    if (this.vertical) {
      const own = this.verticals.get(cid) ?? inRange(this.verticalRanges, cid);
      glyph.vertical = own ? { advance: own[0], x: own[1], y: own[2] } : { advance: this.standardVertical[1], x: width / 2, y: this.standardVertical[0] };
    }
    if (this.program) {
      if (this.outlinesByCid) glyph.gid = this.program.byCid(cid);
      else glyph.gid = this.gids ? ((this.gids[cid * 2] ?? 0) << 8) | (this.gids[cid * 2 + 1] ?? 0) : cid;
    } else if (!glyph.text && cid) this.report(`the font ${this.name} isn't in the file, and the file doesn't say which signs it means`);
    // Which sign a number means is known only to the font. The text the file gives for it is the best guess.
    else if (cid) this.report(`the font ${this.name} isn't in the file; its signs are drawn as the text the file gives for them`);
    return glyph;
  }
}
