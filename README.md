# ePDF

A PDF engine for structured documents, written in TypeScript. It has no runtime dependencies, and the same input always gives the same bytes.

| Package | What it does |
|---|---|
| [`@epdf/core`](packages/core) | PDF writer: pages, text, shapes, JPEG images, links, outlines, attachments, XMP metadata, base-14 and embedded TrueType fonts (subset, with ToUnicode), PDF/A-3 file structure. Also `extractAttachment`, which reads attachments back out of files that epdf wrote. |
| [`@epdf/document`](packages/document) | Layout engine: paragraphs with mixed runs, tables with repeated header rows, images, footnotes, keep-together, keep-with-next, orphan and widow rules, page headers and footers. |
| [`@epdf/einvoice`](packages/einvoice) | EN 16931 invoice model with validation, totals in exact decimal arithmetic, Factur-X / ZUGFeRD CII XML (EN 16931 profile), and `applyFacturX` to attach it to a PDF/A-3 document. |
| [`@epdf/templates`](packages/templates) | Six ready documents: invoice, CV, report, letter, academic paper, screenplay (from Fountain text). |
| [`@epdf/reader`](packages/reader) | Opens PDFs that others made, draws their pages on a canvas and adds signatures and text without changing a byte of the original. Own parser, decryption, fonts and image decoders. |
| [`apps/studio`](apps/studio) | A browser playground: edit the data, see the PDF, download it, drop it back in and go on editing. |

## Install

The packages are not on the npm registry yet. Until the first release, build them from this repository:

```bash
git clone https://github.com/Yasirdora/epdf.git
cd epdf
npm install
npm run build
```

Each package ships ES modules, CommonJS and type declarations for both. They are tested on Node 20, 22 and 24 (the CI workflow runs the build, the type check and the tests on each push); older versions are not tested. The runtime code uses no Node API, so it also runs in a browser, which is how the Studio uses it.

## Examples

### The writer

```ts
import { Document } from '@epdf/core';

const pdf = new Document({ title: 'Hello' });
const page = pdf.addPage(595.28, 841.89); // A4, in points
page.text('Hello', 72, 72, { size: 24 });
const bytes = pdf.build(); // Uint8Array
```

### Reading and signing a PDF that someone else made

```ts
import { PdfFile, renderPage, addMarks } from '@epdf/reader';

const file = new PdfFile(bytes);
const { canvas, missing } = await renderPage(file, file.pages[0], { scale: 2 });
const signed = addMarks(file, [{ kind: 'ink', page: 0, x: 90, y: 640, width: 180, height: 72, color: [17, 23, 22], pad: [600, 240], lines }]);
```

`missing` names what could not be drawn as the file wants it. Show it to the person: a page with a gap should not look complete. More in the [reader's README](packages/reader).

### An invoice with Factur-X data inside

```ts
import { invoiceDocument } from '@epdf/templates';
import { applyFacturX } from '@epdf/einvoice';
import { readFileSync, writeFileSync } from 'node:fs';

const invoice = {
  number: 'INV-2026-0042',
  issueDate: '2026-08-12',
  dueDate: '2026-09-11',
  currency: 'EUR',
  seller: { name: 'Atelier Lovelace SAS', country: 'FR', vatId: 'FR12345678901' },
  buyer: { name: 'Babbage Instruments Ltd', country: 'GB' },
  lines: [
    { description: 'Analytical engine calibration', quantity: 2, unitPrice: 450, vatRate: 20 },
    { description: 'Documentation pack', quantity: 1, unitPrice: 120, vatRate: 5.5 },
  ],
};

// PDF/A-3 needs embedded fonts; a base-14 font makes build() throw.
const theme = {
  font: new Uint8Array(readFileSync('Ubuntu-R.ttf')),
  boldFont: new Uint8Array(readFileSync('Ubuntu-B.ttf')),
  pdfa: '3B' as const,
};

const { doc } = invoiceDocument(invoice, theme);
applyFacturX(doc, invoice); // attaches factur-x.xml and adds the Factur-X XMP
writeFileSync('invoice.pdf', doc.build());
```

The page and the XML take their totals from the same function, `computeTotals`, so they show the same amounts.

### A screenplay from Fountain text

```ts
import { screenplayDocument } from '@epdf/templates';

const { doc } = screenplayDocument(`
INT. BABBAGE'S WORKSHOP - DAY

ADA
(reading a card)
Your mill drops a carry on the ninth digit.

CHARLES ^
Then let us argue about music instead.
`);
const bytes = doc.build();
```

The layout is US Letter in 12 pt Courier, with dual dialogue side by side and `(MORE)` / `(CONT'D)` where dialogue crosses a page.

## What you can rely on

- **No runtime dependencies.** The packages depend only on each other. Compression, font subsetting and number formatting are part of the code.
- **Deterministic output.** No timestamps unless you pass a date, no random identifiers, no `Intl`. Each template has a test that builds the document twice and compares the bytes.
- **Exact money.** `computeTotals` works in whole cents with integer arithmetic: line amounts are rounded half away from zero, VAT is computed per category and rate on the summed basis.
- **The data travels with the file.** Every template attaches the data it was built from as `document.json` (the screenplay attaches its Fountain text). `extractAttachment(pdfBytes, 'document.json')` gives it back, which is how the Studio reopens a PDF for editing. Files made with `@epdf/core` or `@epdf/document` directly carry only what you attach.

## Limits

Read these before you choose epdf for a project.

- **Not validated by an official tool.** The PDF/A-3 and Factur-X output follows the structure the standards require (output intent, embedded fonts, XMP with the Factur-X extension schema, file identifier, CII elements in schema order), and the tests check that structure. The files have not been run through veraPDF or a Factur-X validator such as Mustang, and no test does so. Validate your own output before you archive or send it.
- **The invoice model is a subset of EN 16931.** It covers one seller, one buyer, lines with quantity, net price and VAT (categories S, Z, E, AE, K, G), payment terms and an IBAN. It has no credit notes, no allowances or charges, no prepaid amounts and no delivery details. The seller needs a VAT identifier.
- **Text is laid out left to right, one glyph per character.** There is no shaping for Arabic or Indic scripts, no bidirectional text, no kerning and no hyphenation. Base-14 fonts cover WinAnsi (Western European) characters and throw on anything else; embed a TrueType font for other characters.
- **Fonts:** TrueType outlines (`glyf`) only. OpenType/CFF fonts and font collections are rejected with an error.
- **Images:** JPEG only, greyscale or RGB.
- **Layout:** one column. No floats, no multi-column pages.
- **Not there:** tagged PDF (PDF/UA), digital signatures, encryption, forms.
- **`extractAttachment` is not a PDF parser.** It reads files written by epdf and nothing else. `@epdf/reader` is the parser.
- **The reader has limits of its own**, listed in [its README](packages/reader#limits).

## Development

```bash
npm install
npm run build       # the packages, then the Studio
npm test            # 866 tests in the five packages
npm run typecheck
npm run dev -w @epdf/studio
```

This is an npm workspaces monorepo; each package is built with tsup. The packages import each other's `dist`, so build before you test. `scripts/` holds Python checks that read example PDFs with pypdf.

Seven of the reader's tests compare letters with the fonts that come with macOS. They are skipped where those fonts are missing, so the CI workflow, which runs on Linux, runs 859 of the 866.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to make a change, [SECURITY.md](SECURITY.md) for how to report a vulnerability, and [CHANGELOG.md](CHANGELOG.md) for what changed.

## License

[MIT](LICENSE) © 2026 Yasirdora
