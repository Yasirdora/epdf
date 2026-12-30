/**
 * Third review: what the invoice page must show.
 */
import { describe, it, expect } from 'vitest';
import { inflateZlib } from '@epdf/core';
import { fmtPrice, invoiceDocument } from '../src/invoice.js';

const latin1 = (u: Uint8Array) => [...u].map((b) => String.fromCharCode(b)).join('');

function pageText(pdf: Uint8Array): string {
  const s = latin1(pdf);
  let out = '';
  const re = /stream\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('\nendstream', start);
    try {
      const text = latin1(inflateZlib(Uint8Array.from(s.slice(start, end), (c) => c.charCodeAt(0))));
      if (text.includes('BT')) out += text;
    } catch { /* not a compressed text stream */ }
  }
  return out;
}

describe('invoice: a line without VAT', () => {
  it('prints the reason on the page', () => {
    const { doc, totals } = invoiceDocument({
      number: 'R-7',
      issueDate: '2026-08-12',
      dueDate: '2026-09-11',
      currency: 'EUR',
      seller: { name: 'Seller GmbH', country: 'DE', vatId: 'DE123456789' },
      buyer: { name: 'Buyer SARL', country: 'FR', vatId: 'FR12345678901' },
      lines: [
        { description: 'Consulting', quantity: 1, unitPrice: 100, vatRate: 0, vatCategory: 'AE', vatExemptionReason: 'Reverse charge' },
      ],
    });
    expect(totals.gross).toBe(100);
    expect(pageText(doc.build())).toContain('Reverse charge');
  });
});

describe('invoice: a unit price with more than two decimals', () => {
  it('is printed in full, as it is in the XML', () => {
    expect(fmtPrice(0.1234, 'EUR')).toBe('0.1234 €');
    expect(fmtPrice(1450, 'USD')).toBe('$1,450.00');
    const { doc, totals } = invoiceDocument({
      number: 'R-8',
      issueDate: '2026-08-12',
      dueDate: '2026-09-11',
      currency: 'CHF',
      seller: { name: 'Seller AG', country: 'CH', vatId: 'CHE123456789' },
      buyer: { name: 'Buyer SARL', country: 'FR' },
      lines: [{ description: 'Energy (kWh)', quantity: 1000, unitPrice: 0.1234, vatRate: 8.1 }],
    });
    expect(totals.lineAmounts).toEqual([123.4]);
    const text = pageText(doc.build());
    expect(text).toContain('(0.1234 CHF)');
    expect(text).not.toContain('(0.12 CHF)');
  });
});
