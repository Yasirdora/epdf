/**
 * Faults found in the third review, each pinned by the test that proved it.
 */
import { describe, it, expect } from 'vitest';
import { computeTotals, decimalString, round2, validateInvoice, type Invoice } from '../src/model.js';
import { invoiceToCiiXml, xmlEscape } from '../src/cii.js';

function invoice(lines: Invoice['lines'], over: Partial<Invoice> = {}): Invoice {
  return {
    number: 'R-1',
    issueDate: '2026-08-12',
    dueDate: '2026-09-11',
    currency: 'EUR',
    seller: { name: 'Seller GmbH', country: 'DE', vatId: 'DE123456789' },
    buyer: { name: 'Buyer SARL', country: 'FR', vatId: 'FR12345678901' },
    lines,
    ...over,
  };
}

describe('money is exact decimal arithmetic', () => {
  it('rounds a line whose binary product falls just under the half cent', () => {
    // 1.3 × 6.35 = 8.255 exactly, which rounds to 8.26. In IEEE 754 the
    // product is 8.254999999999999 and the old code gave 8.25; about one in
    // eighty quantity-with-one-decimal lines was a cent short this way.
    const t = computeTotals(
      invoice([
        { description: 'a', quantity: 1.3, unitPrice: 6.35, vatRate: 19 },
        { description: 'b', quantity: 1.05, unitPrice: 17.9, vatRate: 19 },
        { description: 'c', quantity: 0.015, unitPrice: 11, vatRate: 19 },
      ]),
    );
    expect(t.lineAmounts).toEqual([8.26, 18.8, 0.17]);
    expect(t.net).toBe(27.23);
  });

  it('rounds VAT that ends on a half cent upwards', () => {
    // 9.50 × 7 % = 0.665 → 0.67; 1.10 × 2.5 % = 0.0275 → 0.03
    const t = computeTotals(invoice([{ description: 'x', quantity: 1, unitPrice: 9.5, vatRate: 7 }]));
    expect(t.vat[0]!.tax).toBe(0.67);
    const u = computeTotals(invoice([{ description: 'x', quantity: 1, unitPrice: 1.1, vatRate: 2.5 }]));
    expect(u.vat[0]!.tax).toBe(0.03);
  });

  it('agrees with integer arithmetic on every price from 0.01 to 20.00 at 7 % and 19 %', () => {
    for (const rate of [7, 19]) {
      for (let cents = 1; cents <= 2000; cents++) {
        const t = computeTotals(invoice([{ description: 'x', quantity: 1, unitPrice: cents / 100, vatRate: rate }]));
        const exact = Math.floor((cents * rate + 50) / 100); // half up, in integers
        expect(Math.round(t.tax * 100)).toBe(exact);
      }
    }
  });

  it('round2 handles numbers JS prints with an exponent', () => {
    expect(round2(1e-7)).toBe(0);
    expect(round2(1.5e21)).toBe(1.5e21);
    expect(Number.isNaN(round2(NaN))).toBe(true);
  });

  it('sums many lines without drift', () => {
    const lines = Array.from({ length: 1000 }, () => ({ description: 'x', quantity: 1, unitPrice: 0.1, vatRate: 20 }));
    const t = computeTotals(invoice(lines));
    expect(t.net).toBe(100);
    expect(t.tax).toBe(20);
    expect(t.gross).toBe(120);
  });
});

describe('CII numbers', () => {
  it('writes the unit price with every decimal, so price × quantity is the line total', () => {
    const inv = invoice([{ description: 'kWh', quantity: 1000, unitPrice: 0.1234, vatRate: 19 }]);
    const xml = invoiceToCiiXml(inv, computeTotals(inv));
    expect(xml).toContain('<ram:ChargeAmount>0.1234</ram:ChargeAmount>');
    expect(xml).toContain('<ram:LineTotalAmount>123.40</ram:LineTotalAmount>');
  });

  it('never writes a number in exponent form', () => {
    expect(decimalString(1e-7)).toBe('0.0000001');
    expect(decimalString(450, 2)).toBe('450.00');
    expect(decimalString(-0.5)).toBe('-0.5');
    const inv = invoice([{ description: 'x', quantity: 0.0000001, unitPrice: 1e7, vatRate: 19 }]);
    const xml = invoiceToCiiXml(inv, computeTotals(inv));
    expect(xml).toContain('>0.0000001</ram:BilledQuantity>');
    expect(xml).not.toMatch(/\de[+-]\d/);
  });

  it('writes an IBAN without the spaces people type', () => {
    const inv = invoice([{ description: 'x', quantity: 1, unitPrice: 1, vatRate: 19 }], { iban: 'DE89 3704 0044 0532 0130 00' });
    expect(invoiceToCiiXml(inv, computeTotals(inv))).toContain('<ram:IBANID>DE89370400440532013000</ram:IBANID>');
  });

  it('drops characters XML 1.0 cannot carry', () => {
    expect(xmlEscape('a\u0000b\u000bc\ud800d\u{1f600}')).toBe('abcd\u{1f600}');
    expect(xmlEscape('tab\tline\n')).toBe('tab\tline\n');
  });
});

describe('VAT categories', () => {
  it('does not call a 0 % line standard rated (BR-S-05)', () => {
    const inv = invoice([
      { description: 'taxed', quantity: 1, unitPrice: 100, vatRate: 19 },
      { description: 'zero rated', quantity: 1, unitPrice: 50, vatRate: 0 },
    ]);
    const totals = computeTotals(inv);
    expect(totals.vat).toEqual([
      { rate: 0, basis: 50, tax: 0, category: 'Z' },
      { rate: 19, basis: 100, tax: 19, category: 'S' },
    ]);
    const xml = invoiceToCiiXml(inv, totals);
    expect(xml).toContain('<ram:CategoryCode>Z</ram:CategoryCode><ram:RateApplicablePercent>0</ram:RateApplicablePercent>');
    expect(xml).not.toContain('<ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>0<');
  });

  it('carries a reverse charge with its reason, in schema order', () => {
    const inv = invoice([
      { description: 'service', quantity: 1, unitPrice: 100, vatRate: 0, vatCategory: 'AE', vatExemptionReason: 'Reverse charge' },
    ]);
    expect(validateInvoice(inv)).toEqual([]);
    const xml = invoiceToCiiXml(inv, computeTotals(inv));
    expect(xml).toContain(
      '<ram:TypeCode>VAT</ram:TypeCode><ram:ExemptionReason>Reverse charge</ram:ExemptionReason>' +
        '<ram:BasisAmount>100.00</ram:BasisAmount><ram:CategoryCode>AE</ram:CategoryCode>',
    );
  });

  it('rejects a category that contradicts the rate or lacks its reason', () => {
    const errors = validateInvoice(
      invoice([
        { description: 'a', quantity: 1, unitPrice: 1, vatRate: 0, vatCategory: 'S' },
        { description: 'b', quantity: 1, unitPrice: 1, vatRate: 19, vatCategory: 'E', vatExemptionReason: 'x' },
        { description: 'c', quantity: 1, unitPrice: 1, vatRate: 0, vatCategory: 'K' },
      ]),
    );
    expect(errors.some((e) => e.startsWith('line 1') && e.includes('BR-S-05'))).toBe(true);
    expect(errors.some((e) => e.startsWith('line 2') && e.includes('BT-152'))).toBe(true);
    expect(errors.some((e) => e.startsWith('line 3') && e.includes('BT-120'))).toBe(true);
  });
});

describe('validateInvoice', () => {
  const line = { description: 'x', quantity: 1, unitPrice: 1, vatRate: 19 };

  it('rejects a date that is not in the calendar', () => {
    expect(validateInvoice(invoice([line], { issueDate: '2026-02-30' })).join()).toContain('BT-2');
    expect(validateInvoice(invoice([line], { issueDate: '2028-02-29' }))).toEqual([]);
  });

  it('rejects a country that is not a two-letter code', () => {
    const inv = invoice([line]);
    inv.buyer.country = 'France';
    expect(validateInvoice(inv).join()).toContain('BT-55');
  });

  it('asks for a due date or payment terms (BR-CO-25)', () => {
    const inv = invoice([line]);
    delete inv.dueDate;
    expect(validateInvoice(inv).join()).toContain('BR-CO-25');
    inv.paymentTerms = '14 days';
    expect(validateInvoice(inv)).toEqual([]);
  });

  it('asks for the seller identifier (BR-CO-26)', () => {
    const inv = invoice([line]);
    delete inv.seller.vatId;
    expect(validateInvoice(inv).join()).toContain('BR-CO-26');
  });

  it('rejects a negative price and a unit code that is not a code', () => {
    const errors = validateInvoice(invoice([{ ...line, unitPrice: -1, unitCode: 'hours"' }]));
    expect(errors.join()).toContain('BR-27');
    expect(errors.join()).toContain('BT-130');
  });
});
