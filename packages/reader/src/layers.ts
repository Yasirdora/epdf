/** Optional content (ISO 32000-2, 8.11): the parts of a page that a file switches off. */
import type { PdfFile } from './file.js';
import { Dict, Name, Ref, type PdfValue } from './objects.js';

/** The most operands one visibility expression may have, nested ones counted. */
const MOST_TERMS = 10000;

export class Layers {
  private readonly off = new Set<Dict>();
  private readonly known = new Set<Dict>();

  constructor(private readonly file: PdfFile) {
    const properties = file.root?.dict('OCProperties');
    if (!properties) return;
    const config = properties.dict('D');
    for (const group of this.groups(properties.get('OCGs'))) this.known.add(group);
    if (config?.name('BaseState') === 'OFF') for (const group of this.known) this.off.add(group);
    for (const group of this.groups(config?.get('ON') ?? null)) this.off.delete(group);
    for (const group of this.groups(config?.get('OFF') ?? null)) this.off.add(group);
    for (const rule of this.groups(config?.get('AS') ?? null)) if (rule.name('Event') === 'View') this.automatic(rule);
  }

  /** Groups that say themselves whether they are for the screen (8.11.4.4). */
  private automatic(rule: Dict): void {
    for (const group of this.groups(rule.get('OCGs'))) {
      const state = group.dict('Usage')?.dict('View')?.name('ViewState');
      if (state === 'OFF') this.off.add(group);
      else if (state === 'ON') this.off.delete(group);
    }
  }

  private groups(list: PdfValue): Dict[] {
    const items = Array.isArray(list) ? list : list === null ? [] : [list];
    return items.map((item) => (item instanceof Ref ? this.file.resolve(item) : item)).filter((item): item is Dict => item instanceof Dict);
  }

  visible(value: PdfValue): boolean {
    const dict = this.file.resolve(value);
    if (!(dict instanceof Dict)) return true;
    if (dict.name('Type') !== 'OCMD') return !this.off.has(dict);
    const expression = dict.get('VE');
    if (Array.isArray(expression)) return this.evaluate(expression, 0, { left: MOST_TERMS });
    const groups = this.groups(dict.get('OCGs'));
    if (!groups.length) return true;
    const on = groups.map((group) => !this.off.has(group));
    switch (dict.name('P')) {
      case 'AllOn': return on.every(Boolean);
      case 'AnyOff': return !on.every(Boolean);
      case 'AllOff': return !on.some(Boolean);
      default: return on.some(Boolean);
    }
  }

  private evaluate(expression: PdfValue[], depth: number, budget: { left: number }): boolean {
    const [operator, ...operands] = expression;
    // Parts of an expression can be shared objects, so a small file can spell out an endless one.
    if (depth > 30 || (budget.left -= expression.length) < 0) return true;
    const values = operands.map((operand) => {
      const item = this.file.resolve(operand);
      // Only groups and nested expressions are operands. Another membership
      // dictionary could lead straight back to this one.
      if (Array.isArray(item)) return this.evaluate(item, depth + 1, budget);
      return !(item instanceof Dict) || !this.off.has(item);
    });
    const name = operator instanceof Name ? operator.name : '';
    return name === 'And' ? values.every(Boolean) : name === 'Not' ? !values[0] : values.some(Boolean);
  }
}
