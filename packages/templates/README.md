# @epdf/templates

Six ready documents on the epdf engine: invoice, CV, report, letter, academic paper and screenplay. Each PDF carries the data it was built from as an attachment.

```bash
npm install @epdf/templates
```

```ts
import { cvDocument, letterDocument, screenplayDocument } from '@epdf/templates';

const cv  = cvDocument({ name: 'Ada Lovelace', experience: [/*…*/] });
const fx  = screenplayDocument(`INT. WORKSHOP - DAY\n\nADA\nIt begins.\n`);
cv.doc.build();  // CV.pdf + embedded document.json
fx.doc.build();  // US Letter screenplay + embedded Fountain source
```

## Templates

| | |
|---|---|
| `invoiceDocument` | Invoice from the EN 16931 model; totals from `@epdf/einvoice` — pair with `applyFacturX` for Factur-X. |
| `cvDocument` | Résumé; a role's heading stays on the same page as its first lines. |
| `reportDocument` | Title page, auto-numbered sections, lists/tables/quotes/images, footnotes, "Page X of Y". |
| `letterDocument` | International business-letter block layout with signature gap. |
| `paperDocument` | Abstract, keywords, numbered sections, hanging-indent references, real footnotes. |
| `screenplayDocument` | Fountain text → US Letter, 12 pt Courier, 54 lines a page: `(MORE)`/`(CONT'D)`, dual dialogue, scene-heading orphan rules, title page. |
| `parseFountain` | The Fountain parser on its own. |

## The data inside the file

Every template attaches `document.json` with the `/Source` relationship. Read it back with `extractAttachment` from `@epdf/core`.

All themes accept `accent`, custom fonts (base-14 or TTF), and `pdfa: '3B' | '3U'`. Part of [epdf](https://github.com/Yasirdora/epdf). MIT © 2026 Yasirdora.
