import { check, unsupported, valid } from './reader.js';

export function pop(stack: number[]): number {
  const value = stack.pop();
  check(value !== undefined, 'empty charstring stack');
  return value;
}

// Adobe TN 5177 §4.4–4.6. The transient array belongs to one glyph invocation.
export class Arithmetic {
  private storage = new Float64Array(32);

  run(operator: number, stack: number[]): void {
    const take = () => pop(stack);
    const slot = () => {
      const i = take();
      check(valid(i, this.storage.length));
      return i;
    };
    const binary = (fn: (a: number, b: number) => number) => {
      const b = take();
      stack.push(fn(take(), b));
    };
    switch (operator) {
      case 3: binary((a, b) => +(!!a && !!b)); break;
      case 4: binary((a, b) => +(!!a || !!b)); break;
      case 5: stack.push(+!take()); break;
      case 9: stack.push(Math.abs(take())); break;
      case 10: binary((a, b) => a + b); break;
      case 11: binary((a, b) => a - b); break;
      case 12: binary((a, b) => a / b); break;
      case 14: stack.push(-take()); break;
      case 15: binary((a, b) => +(a === b)); break;
      case 18: take(); break;
      case 20: this.storage[slot()] = take(); break;
      case 21: stack.push(this.storage[slot()]!); break;
      case 22: {
        const v2 = take(), v1 = take(), s2 = take(), s1 = take();
        stack.push(v1 <= v2 ? s1 : s2);
        break;
      }
      case 23: stack.push(1 - Math.random()); break;
      case 24: binary((a, b) => a * b); break;
      case 26: stack.push(Math.sqrt(take())); break;
      case 27: {
        const a = take();
        stack.push(a, a);
        break;
      }
      case 28: {
        const b = take(), a = take();
        stack.push(b, a);
        break;
      }
      case 29: {
        const index = Math.max(0, take());
        check(valid(index, stack.length));
        stack.push(stack[stack.length - 1 - index]!);
        break;
      }
      case 30: {
        const shift = take(), count = take();
        check(valid(count, stack.length + 1) && Number.isInteger(shift));
        if (count) {
          const n = ((shift % count) + count) % count;
          const tail = stack.splice(stack.length - n);
          stack.splice(stack.length - count + n, 0, ...tail);
        }
        break;
      }
      default: unsupported('Type 2 escape ' + operator);
    }
    check(stack.length <= 48 && (!stack.length || Number.isFinite(stack[stack.length - 1])));
  }
}
