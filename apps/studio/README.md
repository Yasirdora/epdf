# ePDF Studio

A browser playground for the ePDF packages. Pick one of the six documents (invoice, CV, report, letter, paper, screenplay), edit its data on the left and see the PDF on the right.

Every PDF carries the data it was built from. Download one, drop it back onto the page, and you go on editing where you stopped.

The Studio makes the PDFs in the browser. It has no server, and what you type is not sent anywhere.

## Run it

From the root of the repository:

```bash
npm install
npm run build                 # the packages first: the Studio imports their dist
npm run dev -w @epdf/studio   # http://localhost:3000
```

`npm run build -w @epdf/studio` writes a static site to `apps/studio/dist`. Its paths are relative, so it can be served from any folder.

## How it is built

| File | What it does |
|---|---|
| `src/lib/engine.ts` | The bridge to the packages: builds the PDF of a document, and reads the data back out of a PDF. |
| `src/lib/samples.ts` | The six sample documents. |
| `src/pages/Home.tsx` | The page: editor, preview, download and drop. |
| `scripts/validate-studio.ts` | Builds every sample and restores it from its own PDF, without a browser. |

React, Tailwind CSS and Radix UI are used here and only here. The packages have no runtime dependencies.

To check the bridge:

```bash
cd apps/studio
npx tsx scripts/validate-studio.ts
```

## Limits

- It opens PDFs that ePDF made, not those of other programs. For those there is [`@epdf/reader`](../../packages/reader), which the Studio does not use yet.
- The preview is the browser's own PDF viewer. Where a browser has none, the preview stays empty; the download still works.

The sample font is Ubuntu, © 2011 Canonical Ltd., under the Ubuntu Font Licence 1.0.
