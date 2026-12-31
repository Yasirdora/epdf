import { inlinePicture } from '../../src/content.js';
import { Name } from '../../src/objects.js';
import { END, Parser, Word } from '../../src/parser.js';

export interface Event {
  op: string;
  name?: string;
  /** the matrix, the stroke colour and what is open when the operator comes */
  matrix: number[];
  color: number[];
  inText: boolean;
  marked: number;
}

const multiply = (m: number[], n: number[]): number[] => [
  m[0]! * n[0]! + m[2]! * n[1]!, m[1]! * n[0]! + m[3]! * n[1]!, m[0]! * n[2]! + m[2]! * n[3]!, m[1]! * n[2]! + m[3]! * n[3]!,
  m[0]! * n[4]! + m[2]! * n[5]! + m[4]!, m[1]! * n[4]! + m[3]! * n[5]! + m[5]!,
];

/** Reads a content the way readers do, a Q too many ignored, and notes the state at every S and Do. */
export function trace(content: string): Event[] {
  const parser = new Parser(Buffer.from(content, 'latin1'));
  const events: Event[] = [];
  const stack: Array<{ matrix: number[]; color: number[] }> = [];
  let state = { matrix: [1, 0, 0, 1, 0, 0], color: [0, 0, 0] };
  let operands: unknown[] = [];
  let inText = false;
  let marked = 0;
  for (let token = parser.next(); token !== END; token = parser.next()) {
    if (!(token instanceof Word)) {
      operands.push(token);
      continue;
    }
    switch (token.word) {
      case 'q': stack.push({ ...state }); break;
      case 'Q': state = stack.pop() ?? state; break;
      case 'cm': state.matrix = multiply(state.matrix, operands.slice(-6) as number[]); break;
      case 'RG': state.color = operands.slice(-3) as number[]; break;
      case 'BT': inText = true; break;
      case 'ET': inText = false; break;
      case 'BMC': case 'BDC': marked++; break;
      case 'EMC': marked--; break;
      case 'ID': inlinePicture(parser); break;
      case 'S': case 'Do': {
        const last = operands[operands.length - 1];
        events.push({ op: token.word, ...(last instanceof Name ? { name: last.name } : {}), matrix: state.matrix, color: state.color, inText, marked });
      }
    }
    operands = [];
  }
  return events;
}
