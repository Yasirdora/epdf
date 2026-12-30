/**
 * Third review: the Factur-X XMP must declare its own properties.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LayoutDocument } from '@epdf/document';
import { applyFacturX } from '../src/facturx.js';
import type { Invoice } from '../src/model.js';

const latin1 = (u: Uint8Array) => [...u].map((b) => String.fromCharCode(b)).join('');

function invoice(lines: Invoice['lines']): Invoice {
  return {
    number: 'R-1',
    issueDate: '2026-08-12',
    dueDate: '2026-09-11',
    currency: 'EUR',
    seller: { name: 'Seller GmbH', country: 'DE', vatId: 'DE123456789' },
    buyer: { name: 'Buyer SARL', country: 'FR', vatId: 'FR12345678901' },
    lines,
  };
}

describe('Factur-X XMP', () => {
  const fixture = new Uint8Array(
    readFileSync(fileURLToPath(new URL('../../core/test/fixtures/Ubuntu-R.ttf', import.meta.url))),
  );

  it('declares the fx: properties in a PDF/A extension schema', () => {
    const doc = new LayoutDocument({ pdfa: '3B', title: 'Invoice' });
    doc.font('body', fixture);
    applyFacturX(doc, invoice([{ description: 'x', quantity: 1, unitPrice: 1, vatRate: 19 }]));
    doc.paragraph('Invoice', { font: 'body' });
    const pdf = latin1(doc.build());
    expect(pdf).toContain('<pdfaExtension:schemas');
    expect(pdf).toContain('<pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>');
    expect(pdf).toContain('<pdfaSchema:prefix>fx</pdfaSchema:prefix>');
    for (const name of ['DocumentFileName', 'DocumentType', 'Version', 'ConformanceLevel']) {
      expect(pdf).toContain(`<pdfaProperty:name>${name}</pdfaProperty:name>`);
    }
  });
});
