# @epdf/reader

Opens PDFs that other programs made, draws their pages on a canvas, and adds to them without changing a byte of what is there. Everything it needs is in this package: the parser, decryption, the font readers, the image decoders and the painter. There are no runtime dependencies outside ePDF, no WebAssembly and no worker to host.

It was written for one job: a person opens a contract in the browser, signs it and sends it back, and the file never leaves the device. That job sets the rule the whole package follows: **a page is drawn right, or the reader says what is missing.**

## Show a page

```ts
import { PdfFile, renderPage } from '@epdf/reader';

const file = new PdfFile(bytes);                    // Uint8Array; throws NotPdf or PasswordNeeded
const { canvas, text, missing } = await renderPage(file, file.pages[0], { scale: 2 });

document.body.append(canvas);
if (missing.length) console.warn('Not drawn as the file wants it:', missing);
```

`text` is the page's text in reading order of the file, for screen readers and search. `missing` is empty when nothing is missing, as far as this reader can tell. Long pages give way to the browser every few milliseconds, and an `AbortSignal` stops them. A page that is not done after `timeLimit` milliseconds (30 seconds when left out) is returned as far as it got, with a line in `missing`: a file can be made to draw for ever.

`missing` also tells where the file leaves room for doubt, because another reader may then show something else: a font that isn't in the file and can't be matched, content that is cut off or holds unknown operators, a form field whose stored picture shows another text than its value, a check box drawn in another state than its value says.

## Sign it

```ts
import { addMarks, measureText } from '@epdf/reader';

const date = '14 January 2027';
const signed = addMarks(file, [
  // strokes on a 600 x 240 pad, scaled into a box on page 1
  { kind: 'ink', page: 0, x: 90, y: 640, width: 180, height: 72, color: [17, 23, 22], pad: [600, 240], lines },
  { kind: 'text', page: 0, x: 330, y: 660, ...measureText(date, 12)!, size: 12, text: date, color: [17, 23, 22] },
]);
```

Positions are points from the top left corner of the page as a person sees it, whatever its rotation or crop box. The result is an incremental update (ISO 32000-1, 7.5.6): the original file, byte for byte, with the new objects after it. So the original can always be cut out again, and an earlier digital signature still covers exactly the bytes it was made for.

A mark becomes part of the page's content, behind everything else the page has. In two cases it becomes a locked stamp above the page instead: when it lies on a form field or another annotation, which readers paint over the content and would paint over the ink; and in a file that is signed digitally, where a stamp is a change that signature allows for and new content is not.

A certified file (DocMDP) that allows no changes, or only filling in its form, is refused: any mark would make its certificate invalid. `certification(file)` tells the level; `addMarks(file, marks, { breakCertification: true })` adds the marks all the same.

`signatureFields(file)` finds the empty signature fields of a form, `hasDigitalSignature(file)` tells you when a file is signed already, and `Update` is the lower level for other changes.

## What it reads

| | |
|---|---|
| Structure | cross-reference tables and streams, hybrid files, object streams, page trees with faults; damaged files are repaired by reading them from end to end |
| Encryption | RC4 and AES, 40 to 256 bits (security handler revisions 2 to 6) |
| Filters | Flate, LZW, ASCII85, ASCIIHex, RunLength, with PNG and TIFF predictors |
| Images | JPEG (baseline and progressive, RGB, YCbCr, CMYK), JPEG 2000, JBIG2, CCITT Group 3 and 4, soft masks, colour keys |
| Fonts | TrueType, OpenType/CFF, Type 1, Type 3, CID fonts, embedded character maps |
| Colour | device, calibrated, Lab, Indexed, Separation, DeviceN; ICC profiles by their number of components |
| Painting | paths, clipping, dashes, all seven shading types, tiling patterns, transparency groups, soft masks, blend modes, optional content, annotations with and without appearance |

## How it is checked

`npm run compare -- <folder> <results>` draws every PDF of a folder with this package and with Mozilla's pdf.js in the same Chrome and compares the pictures. On the 1,136 files of pdf.js's own public test collection, which gathers fifteen years of files that broke some reader:

| First page of each file, 31 December 2026, pdf.js 6.5.438 | |
|---|---|
| drawn by both | 1,114 |
| the same: at most 0.4 % of the page differs | 90.1 % |
| close: at most 2 % | 94.5 % |
| further apart, and `missing` says why | 44 pages |
| further apart without a word | 17 pages |

The 17 were looked at one by one beside Apple's drawing: gradients, patterns and blending where ePDF draws what Apple's PDFKit draws or what the standard says, and small differences in the shade of a colour or the edge of a letter. One file can't be opened because it is packed with Brotli; three open here and not in pdf.js, eleven in neither. This shows how often two readers agree on difficult files. It doesn't show that either is right, and it says nothing about files nobody has collected yet.

`compare/apple.js` draws disputed pages with PDFKit as a third opinion. pdf.js is a development dependency for this comparison only; no code of it is used or shipped.

## Limits

- **Predefined character maps for Chinese, Japanese and Korean** (`90ms-RKSJ-H`, `UniGB-UTF16-H` and so on) are not included, only Identity and maps inside the file. Text that needs one is reported as missing. Simple fonts of old Asian systems (SimSun, MS-Mincho and the like, named but not in the file) are read by the encoding of their system, with a report.
- **Fonts that aren't in the file** are drawn with the closest font of the device, fitted to the widths the file gives. The letters are right, their shapes are another font's.
- **Colour** is good for reading, not for proofing: ICC profiles are not evaluated, overprint and transfer functions are ignored (the latter with a report), CMYK is converted with a formula.
- **Knockout groups** are drawn as ordinary groups, with a report.
- **Form fields** are shown as the file draws them, also where the form asks readers to draw them anew (`NeedAppearances`); they can't be filled in. XFA forms, JavaScript, sound and video are ignored.
- **A page that stands twice in a file** is one object: a mark on it shows in both places.
- **`addMarks` puts ink on a page.** It makes no cryptographic signature and proves nothing about who signed.
- **A repaired file** (`file.repaired`) can be added to when every object reads the same afterwards; otherwise `addMarks` refuses. Tell the person: another reader may repair it in another way.
- **Usage rights** (UR3), which switch on extra functions in Adobe's free reader, end with any change to the file, as they do with every program that isn't Adobe's.
- Encrypted files can be read, but not added to.
- Brotli compression is not supported yet.

The tests run on Node (20, 22 and 24 in the CI workflow); the drawing is compared in Chrome. Safari and Firefox are not tested yet. Part of [ePDF](https://github.com/Yasirdora/epdf). MIT © 2026 Yasirdora.
