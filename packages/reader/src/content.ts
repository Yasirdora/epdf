/**
 * A page's content as a whole (ISO 32000-2, 7.8): the streams it is made of,
 * the pictures written into it, and what it leaves open at its end.
 */
import type { PdfFile } from './file.js';
import { Stream, type Dict, type PdfValue } from './objects.js';
import { END, Parser, Word } from './parser.js';

/** The entries of /Contents as they are written: one stream or a list of them. */
export function contentRefs(dict: Dict): PdfValue[] {
  const raw = dict.raw('Contents');
  if (raw === undefined || raw === null) return [];
  const value = dict.get('Contents');
  return Array.isArray(value) ? value : [raw];
}

export function contentStreams(file: PdfFile, dict: Dict): Stream[] {
  return contentRefs(dict).map((item) => file.resolve(item)).filter((item): item is Stream => item instanceof Stream);
}

/** Readers put a line break between the streams: an operator's operands may stand in the stream before. */
export function joinContent(parts: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
    all[at++] = 10;
  }
  return all;
}

/**
 * After ID and one space come raw bytes until EI stands alone (8.9.7).
 * `ended` is false when the content is over before any EI.
 */
export function inlinePicture(parser: Parser): { data: Uint8Array; ended: boolean } {
  const { bytes, end } = parser;
  const from = parser.at + 1;
  const space = (at: number): boolean => at >= end || bytes[at]! === 32 || (bytes[at]! >= 9 && bytes[at]! <= 13) || bytes[at] === 0;
  for (let at = from; at + 1 < end; at++) {
    if (bytes[at] !== 69 || bytes[at + 1] !== 73 || !space(at + 2) || !(space(at - 1) || at === from)) continue;
    // EI can stand in the picture's own bytes; real content that follows is plain text.
    let text = true;
    for (let i = at + 2; i < Math.min(end, at + 12); i++) if (bytes[i]! > 126 || (bytes[i]! < 32 && !space(i))) text = false;
    if (!text) continue;
    parser.at = at + 2;
    return { data: bytes.subarray(from, space(at - 1) && at > from ? at - 1 : at), ended: true };
  }
  parser.at = end;
  return { data: bytes.subarray(from, end), ended: false };
}

export interface Loose {
  /** where a Q stands that closes a state the content never opened; readers ignore it */
  strayRestores: number[];
  /** how many graphics states are still open at the end */
  states: number;
  /** what has to be written to end everything else that is open: a string, a picture, a text object, marked content */
  closing: string;
}

/**
 * What a content leaves loose. Whoever writes after it has to know: an open
 * string would swallow what follows, an open state would move it.
 */
export function looseEnds(content: Uint8Array): Loose {
  const parser = new Parser(content);
  const strayRestores: number[] = [];
  const open: string[] = [];
  const close = (word: string): void => {
    const last = open.lastIndexOf(word);
    if (last >= 0) open.splice(last, 1);
  };
  let states = 0;
  let pictureEnded = true;
  for (let token = parser.next(); token !== END; token = parser.next()) {
    if (!(token instanceof Word)) continue;
    switch (token.word) {
      case 'q': states++; break;
      case 'Q':
        if (states) states--;
        else strayRestores.push(parser.at - 1);
        break;
      case 'BT': open.push('ET'); break;
      case 'ET': close('ET'); break;
      case 'BMC': case 'BDC': open.push('EMC'); break;
      case 'EMC': close('EMC'); break;
      case 'ID': pictureEnded = inlinePicture(parser).ended; break;
    }
  }
  // A line break first: it ends a comment, and after a backslash it is no part of a string.
  const closing = ['', ...(parser.unclosed ? [parser.unclosed] : []), ...(pictureEnded ? [] : ['EI']), ...open.reverse()].join('\n');
  return { strayRestores, states, closing };
}
