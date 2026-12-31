import { Arithmetic, pop } from './arithmetic.js';
import type { Outline } from './index.js';
import { standardName } from './names.js';
import type { Glyph, Matrix } from './program.js';
import { check, Reader, unsupported } from './reader.js';

export interface Instructions {
  bytes: Uint8Array;
  type1?: boolean;
  local?(index: number): Uint8Array;
  global?(index: number): Uint8Array;
  nominal?: number;
  defaultWidth?: number;
  transform?: Matrix;
}

export function compactNumber(first: number, input: Reader): number {
  if (first <= 246) return first - 139;
  if (first <= 250) return 108 + 256 * (first - 247) + input.byte();
  return -108 - 256 * (first - 251) - input.byte();
}

function transform(path: Outline, [a, b, c, d, tx, ty]: Matrix): void {
  for (let i = 0; i < path.length;) {
    const cmd = path[i++]!;
    const pairs = cmd === 3 ? 0 : cmd === 2 ? 3 : 1;
    for (let j = 0; j < pairs; j++, i += 2) {
      const x = path[i]!, y = path[i + 1]!;
      path[i] = a * x + c * y + tx;
      path[i + 1] = b * x + d * y + ty;
    }
  }
}

interface Accent {
  dx: number;
  dy: number;
  base: number;
  mark: number;
}

const NEEDS_OPERANDS = new Set([5, 6, 7, 8, 24, 25, 26, 27, 30, 31]);

class CharString {
  private stack: number[] = [];
  private arithmetic = new Arithmetic();
  private results: number[] = [];
  private flexPoints?: number[];
  private hints = 0;
  private x = 0;
  private y = 0;
  private open = false;
  private width?: number;
  private path: Outline = [];
  accent?: Accent;

  constructor(private code: Instructions, private budget: { left: number }) {}

  render(): Glyph {
    check(this.execute(new Reader(this.code.bytes), 0), 'missing endchar');
    this.close();
    if (this.code.transform) transform(this.path, this.code.transform);
    check(this.path.every(Number.isFinite) && (this.width === undefined || Number.isFinite(this.width)));
    return { path: this.path, width: this.width };
  }

  private start(): void {
    if (!this.open) this.path.push(0, this.x, this.y);
    this.open = true;
  }

  private close(): void {
    if (this.open) this.path.push(3);
    this.open = false;
  }

  private move(dx: number, dy: number): void {
    if (!this.flexPoints) this.close();
    this.x += dx;
    this.y += dy;
  }

  private line(dx: number, dy: number): void {
    this.start();
    this.path.push(1, this.x += dx, this.y += dy);
  }

  private curve(dx1: number, dy1: number, dx2: number, dy2: number, dx3: number, dy3: number): void {
    this.start();
    const x1 = this.x + dx1, y1 = this.y + dy1;
    const x2 = x1 + dx2, y2 = y1 + dy2;
    this.x = x2 + dx3;
    this.y = y2 + dy3;
    this.path.push(2, x1, y1, x2, y2, this.x, this.y);
  }

  private curves(values: number[], end = values.length): void {
    check(end >= 6 && end % 6 === 0);
    for (let i = 0; i < end; i += 6) {
      this.curve(values[i]!, values[i + 1]!, values[i + 2]!, values[i + 3]!, values[i + 4]!, values[i + 5]!);
    }
  }

  private axisCurves(op: number, v: number[]): void {
    const alternate = op >= 30;
    let horizontal = op === 27 || op === 31;
    const extra = v.length % 4;
    check(v.length >= 4 && extra <= 1);
    let i = !alternate && extra ? 1 : 0;
    let initial = i ? v[0]! : 0;
    for (; i + 4 <= v.length; i += 4) {
      const final = alternate && i + 5 === v.length ? v[i + 4]! : 0;
      const first = v[i]!, last = v[i + 3]!;
      this.curve(horizontal ? first : initial, horizontal ? initial : first,
        v[i + 1]!, v[i + 2]!, horizontal !== alternate ? last : final,
        horizontal !== alternate ? final : last);
      initial = 0;
      if (alternate) horizontal = !horizontal;
    }
  }

  private flex(op: number, v: number[]): void {
    switch (op) {
      case 34: // hflex
        check(v.length === 7);
        this.curve(v[0]!, 0, v[1]!, v[2]!, v[3]!, 0);
        this.curve(v[4]!, 0, v[5]!, -v[2]!, v[6]!, 0);
        break;
      case 35:
        check(v.length === 13);
        this.curves(v, 12);
        break;
      case 36: // hflex1
        check(v.length === 9);
        this.curve(v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, 0);
        this.curve(v[5]!, 0, v[6]!, v[7]!, v[8]!, -v[1]! - v[3]! - v[7]!);
        break;
      case 37: { // flex1
        check(v.length === 11);
        const dx = v[0]! + v[2]! + v[4]! + v[6]! + v[8]!;
        const dy = v[1]! + v[3]! + v[5]! + v[7]! + v[9]!;
        const last = v.pop()!;
        if (Math.abs(dx) > Math.abs(dy)) v.push(last, -dy);
        else v.push(-dx, last);
        this.curves(v);
        break;
      }
    }
  }

  // Adobe Type 1 §8.3–8.4. The first flex point is a reference, not a control.
  private otherSubr(): void {
    const id = pop(this.stack), n = pop(this.stack);
    check(Number.isInteger(n) && n >= 0 && n <= this.stack.length);
    const args = this.stack.splice(this.stack.length - n);
    switch (id) {
      case 1:
        this.start();
        this.flexPoints = [];
        break;
      case 2:
        check(this.flexPoints && this.flexPoints.length < 14);
        this.flexPoints.push(this.x, this.y);
        break;
      case 0: {
        const p = this.flexPoints;
        check(p && p.length === 14 && n === 3);
        this.path.push(2, ...p.slice(2, 8), 2, ...p.slice(8));
        this.flexPoints = undefined;
        this.results.push(args[2]!, args[1]!);
        break;
      }
      case 3:
        check(n === 1);
        this.results.push(args[0]!);
        break;
      default: unsupported('Type 1 OtherSubr ' + id);
    }
    check(this.results.length <= 48);
  }

  private escape(op: number): boolean {
    const v = this.stack;
    if (op === 0) v.length = 0; // dotsection
    else if (!this.code.type1 && op >= 34 && op <= 37) {
      this.flex(op, v);
      v.length = 0;
    } else if (!this.code.type1 || op === 12) {
      this.arithmetic.run(op, v);
    } else {
      switch (op) {
        case 1: case 2: v.length = 0; break;
        case 6:
          check(v.length === 5);
          this.accent = { dx: this.x + v[1]! - v[0]!, dy: this.y + v[2]!, base: v[3]!, mark: v[4]! };
          return true;
        case 7:
          check(v.length === 4);
          this.x = v[0]!;
          this.y = v[1]!;
          this.width = v[2]!;
          v.length = 0;
          break;
        case 16: this.otherSubr(); break;
        case 17: v.push(pop(this.results)); break;
        case 33:
          this.y = pop(v);
          this.x = pop(v);
          break;
        default: unsupported('Type 1 escape ' + op);
      }
    }
    return false;
  }

  // TN 5177 §3.1. Only the first stem, mask, move or endchar can supply a width.
  private readWidth(op: number): void {
    if (this.code.type1 || this.width !== undefined) return;
    const n = this.stack.length;
    const explicit = op === 14 ? n === 1 || n === 5
      : op === 21 ? n === 3 : op === 4 || op === 22 ? n === 2 : n % 2 === 1;
    this.width = explicit ? (this.code.nominal ?? 0) + this.stack.shift()! : this.code.defaultWidth ?? 0;
  }

  private draw(op: number, input: Reader): void {
    const v = this.stack;
    const n = v.length;
    // Some writers leave a drawing operator without operands behind, often right before endchar.
    if (!n && NEEDS_OPERANDS.has(op)) return;
    switch (op) {
      case 1: case 3: case 18: case 19: case 20: case 23:
        this.readWidth(op);
        check(v.length % 2 === 0);
        this.hints += v.length / 2;
        if (op === 19 || op === 20) input.take(Math.ceil(this.hints / 8));
        break;
      case 4: case 21: case 22:
        this.readWidth(op);
        check(v.length === (op === 21 ? 2 : 1));
        this.move(op === 4 ? 0 : v[0]!, op === 22 ? 0 : v[v.length - 1]!);
        break;
      case 5: case 25: {
        const end = op === 25 ? n - 6 : n;
        check(end >= 2 && end % 2 === 0);
        for (let i = 0; i < end; i += 2) this.line(v[i]!, v[i + 1]!);
        if (op === 25) this.curves(v.slice(end));
        break;
      }
      case 6: case 7:
        for (let i = 0; i < n; i++) {
          if ((op + i) % 2) this.line(0, v[i]!);
          else this.line(v[i]!, 0);
        }
        break;
      case 8: this.curves(v); break;
      case 9:
        check(this.code.type1);
        this.close();
        break;
      case 13:
        check(this.code.type1 && n === 2);
        this.x = v[0]!;
        this.width = v[1]!;
        break;
      case 24:
        this.curves(v, n - 2);
        this.line(v[n - 2]!, v[n - 1]!);
        break;
      case 26: case 27: case 30: case 31: this.axisCurves(op, v); break;
      default: unsupported('charstring operator ' + op);
    }
    v.length = 0;
  }

  // A return finishes one frame. An endchar in a subroutine finishes all frames.
  private execute(input: Reader, depth: number): boolean {
    check(depth <= 16, 'charstring recursion');
    const v = this.stack;
    while (input.left) {
      check(--this.budget.left >= 0 && v.length <= 48, 'charstring limit exceeded');
      const op = input.byte();
      if (op === 255) v.push(input.int32() / (this.code.type1 ? 1 : 65536));
      else if (op >= 32) v.push(compactNumber(op, input));
      else if (op === 28 && !this.code.type1) v.push(input.int16());
      else if (op === 10 || op === 29) {
        const subr = op === 10 ? this.code.local : this.code.global;
        check(subr);
        if (this.execute(new Reader(subr(pop(v))), depth + 1)) return true;
      } else if (op === 11) return false;
      else if (op === 12) {
        if (this.escape(input.byte())) return true;
      } else if (op === 14) {
        this.readWidth(op);
        if (!this.code.type1 && v.length) {
          check(v.length === 4);
          this.accent = { dx: v[0]!, dy: v[1]!, base: v[2]!, mark: v[3]! };
        }
        return true;
      } else {
        // Some Type 1 spaces end with 0 0 <reserved> endchar after hsbw.
        if (this.code.type1 && op === 15 && v.length === 2 && v[0] === 0 && v[1] === 0
            && input.left === 1 && input.bytes[input.pos] === 14) {
          v.length = 0;
          continue;
        }
        if (this.code.type1 && op > 14 && op !== 21 && op !== 22 && op < 30) {
          unsupported('Type 1 operator ' + op);
        }
        this.draw(op, input);
      }
    }
    check(false, 'truncated charstring');
  }
}

export function charStrings(instructions: (gid: number) => Instructions, byName: (name: string) => number) {
  return (gid: number): Glyph => {
    const budget = { left: 100000 };
    function render(index: number, depth: number): Glyph {
      check(depth <= 4, 'recursive accent');
      const interpreter = new CharString(instructions(index), budget);
      const glyph = interpreter.render();
      const accent = interpreter.accent;
      if (accent) {
        const part = (code: number) => {
          const name = standardName(code);
          const id = name && byName(name);
          check(id, 'missing accent component');
          return render(id, depth + 1).path;
        };
        const base = part(accent.base);
        const mark = part(accent.mark);
        transform(mark, [1, 0, 0, 1, accent.dx, accent.dy]);
        glyph.path = base.concat(mark);
      }
      return glyph;
    }
    return render(gid, 0);
  };
}
