# @epdf/einvoice

EN 16931 invoices for epdf: an invoice model with validation, totals in exact decimal arithmetic, and Factur-X / ZUGFeRD output.

```bash
npm install @epdf/einvoice
```

```ts
import { applyFacturX, computeTotals, validateInvoice, type Invoice } from '@epdf/einvoice';
import { LayoutDocument } from '@epdf/document';

const invoice: Invoice = { /* number, dates, seller, buyer, lines… */ };

const errors = validateInvoice(invoice);   // one message per fault, each naming its EN 16931 term or rule
const totals = computeTotals(invoice);     // integer cents, rounded half away from zero

const doc = new LayoutDocument({ /* …pdfa: '3B'… */ });
// …render the visual invoice from the SAME invoice object + totals…
applyFacturX(doc, invoice);                // attaches factur-x.xml + fx: XMP
const bytes = doc.build();                 // PDF/A-3B + CII XML inside
```

## What's inside

- **Invoice model** with validation: seller, buyer, dates, lines, VAT rate and category (S, Z, E, AE, K, G), due date or payment terms, IBAN.
- **Exact totals**: quantities, prices and rates are read as the decimal numbers you wrote and multiplied as integers, so 1.3 × 6.35 is 8.255 and rounds to 8.26. The XML and the page take their totals from the same call.
- **Factur-X / ZUGFeRD CII XML** (D16B, EN16931 profile, XSD sequence order), attached as `factur-x.xml` with `/Alternative`, the `fx:` XMP properties and the PDF/A extension schema that declares them.
- Works with any `@epdf/document` layout: use your own design or the invoice in `@epdf/templates`.

## Limits

The model is a subset of EN 16931: one seller and one buyer, no credit notes, no allowances or charges, no prepaid amounts, no delivery details. The seller needs a VAT identifier (BR-CO-26).

The output follows the structure the standards require, and the tests check that structure. It has not been run through veraPDF or a Factur-X validator such as Mustang: validate your own files before you send them. MIT © 2026 Yasirdora — part of [epdf](https://github.com/Yasirdora/epdf).
