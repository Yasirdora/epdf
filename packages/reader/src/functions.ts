import { Dict, Stream, type PdfValue } from './objects.js';

export type ReadStream = (stream: Stream) => Uint8Array;
export type PdfFunction = (inputs: readonly number[]) => number[];

function fail(reason: string): never {
  throw new Error('functions: ' + reason);
}

function array(dict: Dict, key: string, limit: number): PdfValue[] | undefined {
  const value = dict.get(key);
  if (value === null) return undefined;
  if (!Array.isArray(value) || value.length > limit) fail('invalid ' + key);
  return dict.array(key);
}

function numbers(dict: Dict, key: string, count?: number, fallback?: number[]): number[] {
  const values = array(dict, key, count ?? 512) ?? fallback;
  if (!values || (count === undefined ? !values.length : values.length !== count)) fail('invalid ' + key);
  for (const v of values) if (!Number.isFinite(v)) fail('invalid ' + key);
  return values as number[];
}

function intervals(dict: Dict, key: string): number[] {
  const values = numbers(dict, key);
  if (values.length % 2) fail('incomplete ' + key);
  for (let i = 0; i < values.length; i += 2) {
    if (values[i]! > values[i + 1]!) fail('reversed ' + key);
  }
  return values;
}

function clip(v: number, bounds: number[], i: number): number {
  return Math.min(bounds[2 * i + 1]!, Math.max(bounds[2 * i]!, v));
}

function interpolate(t: number, pairs: number[], i: number): number {
  return (1 - t) * pairs[2 * i]! + t * pairs[2 * i + 1]!;
}

function fraction(x: number, low: number, high: number): number {
  return high === low ? 0 : (x - low) / (high - low);
}

// ISO 32000-1, 7.10.2. Read only the corners needed, even for large sample tables.
function sample(data: Uint8Array, index: number, bits: number): number {
  const start = index * bits;
  let offset = Math.floor(start / 8);
  if (bits === 8) return data[offset]!;
  let available = 8 - start % 8;
  let value = data[offset++]! & ((1 << available) - 1);
  while (available < bits) {
    value = value * 256 + data[offset++]!;
    available += 8;
  }
  return Math.floor(value / (1 << (available - bits)));
}

function sampled(stream: Stream, domain: number[], range: number[], read: ReadStream): PdfFunction {
  const d = stream.dict;
  if (d.get('Order') !== null && d.number('Order') !== 1) fail('sample order not supported');
  const bits = d.number('BitsPerSample') ?? 0;
  if (!Number.isInteger(bits) || bits < 1 || bits > 32) fail('invalid BitsPerSample');
  const size = numbers(d, 'Size', domain.length / 2);
  const encode = numbers(d, 'Encode', domain.length, size.flatMap(n => [0, n - 1]));
  const decode = numbers(d, 'Decode', range.length, range);
  const outputs = range.length / 2;
  let count = outputs;
  let corners = 1;
  const strides: number[] = [];
  for (const n of size) {
    strides.push(count);
    count *= n;
    if (!Number.isSafeInteger(n) || n < 1 || count * bits > 2 ** 33) fail('invalid sample size');
    if (n > 1) corners *= 2;
    if (corners * outputs > 65536) fail('sample dimensionality not supported');
  }
  const data = read(stream);
  if (data.length * 8 < count * bits) fail('truncated sample table');
  const max = 2 ** bits - 1;
  return inputs => {
    const indices = [0];
    const weights = [1];
    let base = 0;
    for (let i = 0; i < size.length; i++) {
      const t = fraction(inputs[i]!, domain[2 * i]!, domain[2 * i + 1]!);
      const x = Math.min(size[i]! - 1, Math.max(0, interpolate(t, encode, i)));
      if (!Number.isFinite(x)) fail('invalid sample position');
      const low = Math.floor(x);
      base += low * strides[i]!;
      const f = x - low;
      if (f === 0) continue;
      const length = indices.length;
      for (let j = 0; j < length; j++) {
        indices.push(indices[j]! + strides[i]!);
        weights.push(weights[j]! * f);
        weights[j] = weights[j]! * (1 - f);
      }
    }
    const result = new Array<number>(outputs).fill(0);
    for (let j = 0; j < indices.length; j++) {
      for (let k = 0; k < outputs; k++) {
        result[k] = result[k]! + weights[j]! * sample(data, base + indices[j]! + k, bits);
      }
    }
    return result.map((v, k) => interpolate(v / max, decode, k));
  };
}

function exponential(dict: Dict): PdfFunction {
  const n = dict.number('N');
  if (n === undefined || !Number.isFinite(n)) fail('invalid exponent');
  const start = numbers(dict, 'C0', undefined, [0]);
  const end = numbers(dict, 'C1', start.length, [1]);
  return inputs => {
    const t = inputs[0]! ** n;
    return start.map((v, i) => v + t * (end[i]! - v));
  };
}

type Compile = (value: PdfValue) => PdfFunction;

function stitching(dict: Dict, domain: number[], compile: Compile): PdfFunction {
  const parts = array(dict, 'Functions', 1024);
  if (!parts?.length) fail('missing stitch functions');
  const bounds = [domain[0]!, ...numbers(dict, 'Bounds', parts.length - 1), domain[1]!];
  for (let i = 1; i < bounds.length; i++) {
    if (bounds[i]! < bounds[i - 1]!) fail('unordered stitch bounds');
  }
  const encode = numbers(dict, 'Encode', 2 * parts.length);
  const functions = parts.map(compile);
  return inputs => {
    const x = inputs[0]!;
    let low = 0;
    let high = functions.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (x < bounds[mid]!) high = mid;
      else low = mid;
    }
    const t = fraction(x, bounds[low]!, bounds[low + 1]!);
    return functions[low]!([interpolate(t, encode, low)]);
  };
}

type Operand = number | boolean;
type Stack = Operand[];
type Operation = (stack: Stack) => void;

function pop(stack: Stack): Operand {
  return stack.pop() ?? fail('calculator stack underflow');
}

function numeric(v: Operand): number {
  return typeof v === 'number' ? v : fail('number expected');
}

function integer(v: Operand): number {
  const n = numeric(v);
  if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) fail('integer expected');
  return n;
}

function unary(fn: (a: number) => number): Operation {
  return s => s.push(fn(numeric(pop(s))));
}

function binary(fn: (a: number, b: number) => Operand): Operation {
  return s => {
    const b = numeric(pop(s));
    s.push(fn(numeric(pop(s)), b));
  };
}

function logical(fn: (a: number, b: number) => number): Operation {
  return s => {
    const b = pop(s);
    const a = pop(s);
    if (typeof a === 'boolean' && typeof b === 'boolean') s.push(!!fn(+a, +b));
    else s.push(fn(integer(a), integer(b)));
  };
}

function depth(s: Stack): number {
  const n = integer(pop(s));
  if (n < 0 || n > s.length) fail('invalid stack depth');
  return n;
}

const radians = Math.PI / 180;
const operators: Record<string, Operation> = {
  abs: unary(Math.abs), ceiling: unary(Math.ceil), floor: unary(Math.floor),
  round: unary(Math.round), truncate: unary(Math.trunc), neg: unary(a => -a),
  cvi: unary(a => integer(Math.trunc(a))), cvr: unary(a => a),
  ln: unary(Math.log), log: unary(Math.log10), sqrt: unary(Math.sqrt),
  sin: unary(a => Math.sin(a * radians)), cos: unary(a => Math.cos(a * radians)),
  atan: binary((a, b) => {
    if (a === 0 && b === 0) fail('undefined angle');
    const angle = Math.atan2(a, b) / radians;
    return angle < 0 ? angle + 360 : angle;
  }),
  add: binary((a, b) => a + b), sub: binary((a, b) => a - b),
  mul: binary((a, b) => a * b), div: binary((a, b) => a / b),
  idiv: binary((a, b) => integer(Math.trunc(integer(a) / integer(b)))),
  mod: binary((a, b) => integer(a) % integer(b)), exp: binary(Math.pow),
  lt: binary((a, b) => a < b), le: binary((a, b) => a <= b),
  gt: binary((a, b) => a > b), ge: binary((a, b) => a >= b),
  eq: s => s.push(pop(s) === pop(s)), ne: s => s.push(pop(s) !== pop(s)),
  and: logical((a, b) => a & b), or: logical((a, b) => a | b), xor: logical((a, b) => a ^ b),
  not: s => {
    const a = pop(s);
    s.push(typeof a === 'boolean' ? !a : ~integer(a));
  },
  bitshift: binary((a, b) => {
    integer(a);
    if (Math.abs(integer(b)) >= 32) return 0;
    return b < 0 ? a >>> -b : a << b;
  }),
  true: s => s.push(true), false: s => s.push(false),
  pop: s => { pop(s); },
  dup: s => {
    const a = pop(s);
    s.push(a, a);
  },
  exch: s => {
    const b = pop(s);
    s.push(b, pop(s));
  },
  index: s => {
    const n = depth(s);
    s.push(s[s.length - 1 - n] ?? fail('invalid index'));
  },
  copy: s => {
    const n = depth(s);
    s.push(...s.slice(s.length - n));
  },
  roll: s => {
    const shift = integer(pop(s));
    const n = depth(s);
    if (!n) return;
    const k = ((shift % n) + n) % n;
    const tail = s.splice(s.length - k, k);
    s.splice(s.length - n + k, 0, ...tail);
  },
};

// ISO 32000-1, 7.10.5. Procedures occur only as operands of if and ifelse.
type Instruction = Operation | { jump: number; conditional: boolean };

function calculator(data: Uint8Array, outputs: number): PdfFunction {
  if (data.length > 1048576) fail('calculator program too large');
  let source = '';
  for (const byte of data) source += String.fromCharCode(byte);
  const tokens: string[] = [];
  for (const match of source.matchAll(/%[^\r\n]*|[{}]|[^\0\t\n\f\r %{}]+/g)) {
    if (match[0][0] === '%') continue;
    if (tokens.length >= 32768 || match[0].length > 128) fail('calculator limit exceeded');
    tokens.push(match[0]);
  }
  const code: Instruction[] = [];
  let position = 0;
  function block(level: number): void {
    if (level > 64 || tokens[position++] !== '{') fail('invalid procedure');
    while (position < tokens.length) {
      const word = tokens[position++]!;
      if (word === '}') return;
      if (word === '{') {
        position--;
        const branch = { jump: 0, conditional: true };
        code.push(branch);
        block(level + 1);
        if (tokens[position] === '{') {
          const skip = { jump: 0, conditional: false };
          code.push(skip);
          branch.jump = code.length;
          block(level + 1);
          skip.jump = code.length;
          if (tokens[position++] !== 'ifelse') fail('expected ifelse');
        } else {
          branch.jump = code.length;
          if (tokens[position++] !== 'if') fail('expected if');
        }
      } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
        const value = Number(word);
        code.push(s => s.push(value));
      } else if (Object.prototype.hasOwnProperty.call(operators, word)) {
        code.push(operators[word]!);
      } else fail('calculator operator not supported: ' + word);
    }
    fail('unterminated procedure');
  }
  block(0);
  if (position !== tokens.length) fail('extra calculator tokens');
  return inputs => {
    const stack: Stack = inputs.slice();
    let pc = 0;
    while (pc < code.length) {
      const instruction = code[pc++]!;
      if (typeof instruction === 'function') {
        instruction(stack);
        const top = stack[stack.length - 1];
        if (typeof top === 'number' && !Number.isFinite(top)) fail('undefined arithmetic');
        if (stack.length > 1024) fail('calculator stack overflow');
      } else if (instruction.conditional) {
        const condition = pop(stack);
        if (typeof condition !== 'boolean') fail('boolean expected');
        if (!condition) pc = instruction.jump;
      } else pc = instruction.jump;
    }
    if (stack.length !== outputs) fail('wrong calculator result count');
    return stack.map(numeric);
  };
}

export function makeFunction(value: PdfValue, read: ReadStream): PdfFunction {
  let budget = 2048;
  function compile(item: PdfValue, level: number): PdfFunction {
    if (--budget < 0 || level > 32) fail('recursive or excessive functions');
    const next = (v: PdfValue) => compile(v, level + 1);
    if (Array.isArray(item)) {
      if (!item.length || item.length > 256) fail('invalid function array');
      const parts = Array.from(item, next);
      return inputs => {
        const result: number[] = [];
        for (const part of parts) {
          const values = part(inputs);
          if (result.length + values.length > 512) fail('too many outputs');
          result.push(...values);
        }
        return result;
      };
    }
    const d = item instanceof Stream ? item.dict : item;
    if (!(d instanceof Dict)) fail('expected function dictionary');
    const type = d.number('FunctionType');
    const domain = intervals(d, 'Domain');
    const range = type === 0 || type === 4 || d.get('Range') !== null ? intervals(d, 'Range') : undefined;
    if ((type === 2 || type === 3) && domain.length !== 2) fail('expected one input');
    let fn: PdfFunction;
    switch (type) {
      case 0:
      case 4:
        if (!(item instanceof Stream)) fail('expected function stream');
        fn = type === 0 ? sampled(item, domain, range!, read) : calculator(read(item), range!.length / 2);
        break;
      case 2: fn = exponential(d); break;
      case 3: fn = stitching(d, domain, next); break;
      default: fail('function type not supported');
    }
    return inputs => {
      if (inputs.length * 2 !== domain.length) fail('wrong input count');
      const args: number[] = [];
      for (let i = 0; i < inputs.length; i++) {
        if (!Number.isFinite(inputs[i])) fail('invalid input');
        args.push(clip(inputs[i]!, domain, i));
      }
      const values = fn(args);
      if (range && values.length * 2 !== range.length) fail('wrong output count');
      for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i])) fail('invalid result');
        if (range) values[i] = clip(values[i]!, range, i);
      }
      return values;
    };
  }
  return compile(value, 0);
}
