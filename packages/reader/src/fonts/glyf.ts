import type { Outline } from './index.js';
import { check, long, Reader, recover, slice, valid, word } from './reader.js';

interface Point {
  x: number;
  y: number;
  on: boolean;
  last: boolean;
}

interface Budget {
  nodes: number;
  points: number;
}

function coordinate(input: Reader, flag: number, short: number): number {
  const positiveOrSame = flag & (short << 3);
  if (flag & short) return positiveOrSame ? input.byte() : -input.byte();
  return positiveOrSame ? 0 : input.int16();
}

function simple(input: Reader, contours: number, budget: Budget): Point[] {
  const ends = new Uint16Array(contours);
  for (let i = 0; i < contours; i++) {
    ends[i] = input.uint16();
    check(i === 0 || ends[i]! > ends[i - 1]!);
  }
  input.take(input.uint16());
  const count = ends[contours - 1]! + 1;
  budget.points -= count;
  check(budget.points >= 0);
  const flags = new Uint8Array(count);
  for (let i = 0; i < count;) {
    const flag = input.byte();
    const next = i + 1 + ((flag & 8) ? input.byte() : 0);
    check(next <= count);
    flags.fill(flag, i, next);
    i = next;
  }
  const points: Point[] = [];
  let x = 0;
  let y = 0;
  for (const flag of flags) {
    x += coordinate(input, flag, 2);
    points.push({ x, y, on: !!(flag & 1), last: false });
  }
  for (let i = 0; i < count; i++) {
    y += coordinate(input, flags[i]!, 4);
    points[i]!.y = y;
  }
  for (const i of ends) points[i]!.last = true;
  return points;
}

function* components(input: Reader) {
  let flags: number;
  do {
    flags = input.uint16();
    const gid = input.uint16();
    const xy = !!(flags & 2);
    const argument = () => flags & 1
      ? (xy ? input.int16() : input.uint16())
      : (xy ? input.signedByte() : input.byte());
    const first = argument();
    const second = argument();
    let a = 1, b = 0, c = 0, d = 1;
    const scale = () => input.int16() / 16384;
    if (flags & 8) a = d = scale();
    else if (flags & 64) {
      a = scale();
      d = scale();
    } else if (flags & 128) {
      a = scale();
      b = scale();
      c = scale();
      d = scale();
    }
    yield { flags, gid, xy, first, second, a, b, c, d };
  } while (flags & 32);
}

type Component = ReturnType<typeof components> extends Generator<infer T> ? T : never;

function attach(parent: Point[], child: Point[], part: Component): void {
  const { a, b, c, d, flags, first, second } = part;
  for (const p of child) {
    const { x, y } = p;
    p.x = a * x + c * y;
    p.y = b * x + d * y;
  }
  let dx = first;
  let dy = second;
  if (part.xy) {
    // OpenType 'glyf', Composite glyphs. Default to unscaled offsets.
    if ((flags & 0x1800) === 0x0800) {
      dx = a * first + c * second;
      dy = b * first + d * second;
    }
    if (flags & 4) {
      dx = Math.round(dx);
      dy = Math.round(dy);
    }
  } else {
    const target = parent[first];
    const anchor = child[second];
    check(target && anchor, 'invalid component point');
    dx = target.x - anchor.x;
    dy = target.y - anchor.y;
  }
  for (const p of child) {
    p.x += dx;
    p.y += dy;
    parent.push(p);
  }
}

interface Position { x: number; y: number }

function middle(a: Position, b: Position): Position {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function quadratic(path: Outline, from: Position, control: Position, to: Position): void {
  path.push(2, (from.x + 2 * control.x) / 3, (from.y + 2 * control.y) / 3,
    (to.x + 2 * control.x) / 3, (to.y + 2 * control.y) / 3, to.x, to.y);
}

function contour(path: Outline, points: Point[], begin: number, end: number): void {
  const first = points[begin]!;
  const last = points[end]!;
  if (begin === end) return;
  // Implied points must be inserted after composite point matching.
  const start = first.on ? first : last.on ? last : middle(last, first);
  if (first.on) begin++;
  else if (last.on) end--;
  path.push(0, start.x, start.y);
  let current = start;
  let control: Point | undefined;
  for (let i = begin; i <= end; i++) {
    const p = points[i]!;
    if (control) {
      const next = p.on ? p : middle(control, p);
      quadratic(path, current, control, next);
      current = next;
    } else if (p.on) {
      path.push(1, p.x, p.y);
      current = p;
    }
    control = p.on ? undefined : p;
  }
  if (control) quadratic(path, current, control, start);
  path.push(3);
}

export function glyf(data: Uint8Array, loca: Uint8Array, wide: boolean, count: number,
  width: (gid: number) => number | undefined, shifted = false) {
  const offset = (i: number) => wide ? long(loca, 4 * i) : 2 * word(loca, 2 * i);
  let sorted: number[] | undefined;
  function following(at: number): number {
    sorted ??= Array.from({ length: count + 1 }, (_, i) => offset(i)).sort((a, b) => a - b);
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid]! > at) high = mid;
      else low = mid + 1;
    }
    return Math.min(sorted[low] ?? data.length, data.length);
  }

  function glyph(gid: number): Reader {
    check(valid(gid, count));
    const at = offset(gid);
    const next = offset(gid + 1);
    // Glyphs stored out of order: each one reaches to the next higher offset.
    const length = (next < at ? following(at) : next) - at;
    if (!shifted || !length) return new Reader(slice(data, at, length));
    // The loss may be before or after this glyph. Accept only one
    // plausible header and check the decoded points against its bounds.
    const plausible = (pos: number) => {
      if (pos < 0 || length < 10 || pos + length > data.length) return false;
      const input = new Reader(data, pos);
      const contours = input.int16();
      const x = input.int16();
      const y = input.int16();
      return contours >= -1 && contours !== 0 && contours * 2 + 10 <= length
        && x <= input.int16() && y <= input.int16();
    };
    const before = plausible(at);
    check(before !== plausible(at - 1));
    return new Reader(slice(data, before ? at : at - 1, length));
  }

  function load(gid: number, depth: number, budget: Budget): Point[] {
    check(depth <= 32 && --budget.nodes >= 0, 'excessive composite expansion');
    const input = glyph(gid);
    if (!input.left) return [];
    const contours = input.int16();
    input.take(8);
    if (!contours) return [];
    if (contours > 0) {
      const points = simple(input, contours, budget);
      if (shifted) {
        const box = new Reader(input.bytes, 2);
        let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
        for (const point of points) {
          left = Math.min(left, point.x);
          bottom = Math.min(bottom, point.y);
          right = Math.max(right, point.x);
          top = Math.max(top, point.y);
        }
        check(left === box.int16() && bottom === box.int16() && right === box.int16() && top === box.int16());
      }
      return points;
    }
    const result: Point[] = [];
    for (const part of components(input)) {
      attach(result, load(part.gid, depth + 1, budget), part);
    }
    return result;
  }

  function metricSource(gid: number): number {
    for (let depth = 0; depth <= 32; depth++) {
      const input = glyph(gid);
      if (!input.left || input.int16() >= 0) return gid;
      input.take(8);
      let next: number | undefined;
      let remaining = 4096;
      for (const part of components(input)) {
        check(--remaining >= 0);
        if (part.flags & 512) next = part.gid;
      }
      if (next === undefined) return gid;
      gid = next;
    }
    check(false, 'cyclic component metrics');
  }

  return {
    read(gid: number) {
      const points = load(gid, 0, { nodes: 4096, points: 131072 });
      const path: Outline = [];
      let begin = 0;
      for (let i = 0; i < points.length; i++) {
        if (points[i]!.last) {
          contour(path, points, begin, i);
          begin = i + 1;
        }
      }
      return { path };
    },
    advance: (gid: number) => width(recover(() => metricSource(gid), gid)),
  };
}
