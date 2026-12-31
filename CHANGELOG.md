# Changelog

All notable changes to epdf are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### `@epdf/reader`: new

Opens, draws and signs PDFs that other programs made: parser with repair,
decryption (revisions 2 to 6), TrueType, CFF, Type 1 and Type 3 fonts, JPEG,
JPEG 2000, JBIG2 and CCITT images, shadings, patterns, transparency, and
append-only updates that leave the original bytes untouched. Compared page by
page with pdf.js; what can't be drawn is reported.

### Everything else

- Renamed to epdf (before: OmniPDF, then xpdf): packages are now `@epdf/core`,
  `@epdf/document`, `@epdf/einvoice` and `@epdf/templates`, and PDFs carry the
  producer `epdf`.
- Studio: a README of its own, a check of every sample in CI, and the starter
  kit's unused components and 39 unused packages removed.
- One CID per used code point with a CIDToGIDMap; compact font subsets without
  hinting; URL, widow, table-header and forced-break fixes from the second review.

### Third review

Fixed

- `@epdf/einvoice`: totals are computed in whole cents with integer
  arithmetic. Before, a line amount whose binary product fell just under half
  a cent was rounded down (1.3 × 6.35 gave 8.25, not 8.26), and
  `round2` returned NaN for numbers JS prints with an exponent.
- `@epdf/einvoice`: the CII unit price keeps all its decimals (0.1234 was
  written as 0.12); quantities and rates are never written in exponent form.
- `@epdf/einvoice`: a 0 % line is VAT category Z, not S (BR-S-05). Lines can
  carry `vatCategory` (S, Z, E, AE, K, G) and `vatExemptionReason`;
  `VatBreakdown` has `category`.
- `@epdf/einvoice`: Factur-X XMP declares the `fx:` properties in a PDF/A
  extension schema (ISO 19005-3, 6.6.2.3).
- `@epdf/einvoice`: `validateInvoice` also rejects dates that are not in the
  calendar, countries that are not two-letter codes, a negative price, a
  malformed unit code, a missing seller VAT identifier (BR-CO-26) and an
  invoice with neither due date nor payment terms (BR-CO-25). Characters XML
  cannot carry are dropped; spaces are removed from the IBAN.
- `@epdf/core`: PDF/A files carry a trailer `/ID` derived from their bytes
  (ISO 19005-3, 6.1.3), and every attachment has a MIME type and an
  `AFRelationship`.
- `@epdf/core`: attachment names and descriptions are PDF text strings. A name
  outside WinAnsi no longer throws, a description with "€" is no longer read
  as a bullet, and `extractAttachment` finds such names again. MIME types are
  escaped as PDF names in full.
- `@epdf/core`: XMP stays well-formed when metadata holds control characters.
- `@epdf/document`: a document with no content is one blank page, not a file
  without pages; a table row with more cells than columns is a clear error,
  not "non-finite PDF number".
- `@epdf/templates`: a screenplay action block one or two lines longer than a
  page no longer breaks pages without end until memory runs out.
- `@epdf/templates`: the invoice prints a unit price with all its decimals
  (`fmtPrice`), and the reason when a line carries no VAT.
- Packages: `exports` gives CommonJS consumers their own type declarations
  (`index.d.cts`).

Added

- CI workflow (build, type check, tests on Node 20, 22 and 24), `SECURITY.md`,
  `CONTRIBUTING.md`. The publish workflow targets the npm registry and runs
  the tests first.

Changed

- `engines` is Node 20 or later: the test tools no longer run on Node 18, so
  nothing older is tested.
- READMEs state what is tested and what is not: no claim of validation by
  veraPDF or Mustang, and a list of limits.

## [0.1.0] — 2026-08-12

First public release.

### @epdf/core
- Deterministic PDF writer: object allocator, xref/trailer, streams.
- Own fixed-Huffman DEFLATE (RFC 1950 zlib format) and INFLATE with
  header/adler32 verification — zero dependencies.
- Base-14 fonts with AFM metrics + WinAnsi encoding; embedded TrueType
  (glyf) parser, subsetter, Type0/Identity-H with ToUnicode maps.
- JPEG embedding, link annotations, document outlines, file attachments,
  XMP metadata (UTF-8 with BOM).
- PDF/A-3: sRGB OutputIntent, pdfaid XMP, AFRelationship; base-14 fonts
  rejected at build time with a clear error.
- Reader: `extractEmbeddedFiles` / `extractAttachment` (living-payload
  round-trip).

### @epdf/document
- Layout engine: paragraphs with mixed styled runs, tables (column
  solving, repeated headers, row chunking), images, spacers, page breaks.
- Pagination: keepTogether/keepWithNext, orphans/widows, convergence
  fixpoint for footnotes (NonConvergenceError diagnostics).
- Render furniture: page header/footer callbacks with font resolution
  (`FurnitureContext.font`) and total page count.

### @epdf/einvoice
- EN 16931 invoice model with validation and decimal-exact totals
  (decimal-string scaling; shared by XML and visual layer).
- Factur-X / ZUGFeRD CII XML (D16B, EN16931 profile, XSD sequence order).
- `applyFacturX`: attaches factur-x.xml + fx: XMP extension in one call.

### @epdf/templates
- Invoice (single source of truth for totals; branded theme).
- CV, business letter, report (title page, numbered sections, rich
  blocks, "Page X of Y"), academic paper (abstract, hanging-indent
  references, footnotes).
- Screenplay: complete Fountain parser + self-paginating Courier layout
  with (MORE)/(CONT'D), dual dialogue, scene-heading orphan rules,
  furniture-drawn title page.
- Every template embeds its source as `document.json` (living payload);
  screenplay round-trips its Fountain text.

### apps/studio
- epdf Studio playground (React + Vite): six template tabs, live
  preview, download, drag-back restore from document.json.

### Validation
- 179 tests across the monorepo; every template byte-determinism-tested.
- External validation scripts (pypdf, xml.dom) for Factur-X and all
  template examples: `scripts/validate-facturx.py`,
  `scripts/validate-phase3.py`, `apps/studio/scripts/validate-studio.ts`.

### Known limitations
- Factur-X structural conformance verified; official validator CI
  (veraPDF, Mustang) pending — treat as pre-certification.
- Single-column layout; TrueType (glyf) fonts only; Latin scripts only.

[0.1.0]: https://github.com/Yasirdora/epdf/releases/tag/v0.1.0
