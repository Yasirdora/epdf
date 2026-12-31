# @epdf/core

A PDF writer with no runtime dependencies. The same input always gives the same bytes. The other epdf packages are built on it.

```bash
npm install @epdf/core
```

```ts
import { Document } from '@epdf/core';

const pdf = new Document({ title: 'Hello' });
const page = pdf.addPage(595.28, 841.89); // A4
page.text('Hello', 72, 72, { size: 24 });
const bytes: Uint8Array = pdf.build();
```

## What's inside

- **Deterministic output**: own fixed-Huffman DEFLATE, no timestamps unless you pass a date, no random identifiers.
- **Fonts**: base-14 with AFM metrics and WinAnsi; embedded TrueType with parsing, subsetting, Type0/Identity-H and ToUnicode maps.
- **Also**: JPEG images (greyscale and RGB), link annotations, outlines, file attachments, XMP metadata.
- **PDF/A-3 structure**: sRGB output intent, pdfaid XMP, a file identifier, a MIME type and AFRelationship on attachments; a base-14 font in PDF/A mode makes `build()` throw. The output has not been run through veraPDF; validate your own files.
- **Reader**: `extractEmbeddedFiles` / `extractAttachment` read attachments back out of files that epdf wrote. They are not a general PDF parser.
- **No runtime dependencies**. ES modules, CommonJS and types for both. Tested on Node 20, 22 and 24; runs in browsers.

Not supported: OpenType/CFF fonts, font collections, PNG, text shaping, kerning, encryption, signatures, tagged PDF.

Part of [epdf](https://github.com/Yasirdora/epdf). MIT © 2026 Yasirdora.
