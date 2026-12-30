#!/usr/bin/env osascript -l JavaScript
// osascript -l JavaScript compare/apple.js <folder of PDFs> <results folder> name:page …
// Draws pages with Apple's PDFKit: the judge where ePDF and pdf.js disagree. Needs macOS, nothing to build.
ObjC.import('PDFKit');
ObjC.import('AppKit');
function run([folder, target, ...wanted]) {
  const WIDTH = 600;
  const failed = [];
  for (const item of wanted) {
    const [name, number] = item.split(':');
    const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(`${folder}/${name}.pdf`));
    const page = doc.isNil() ? doc : doc.pageAtIndex(Number(number) - 1);
    if (page.isNil()) { failed.push(item); continue; }
    const box = page.boundsForBox($.kPDFDisplayBoxCropBox).size;
    const turned = page.rotation % 180 !== 0;
    const [w, h] = turned ? [box.height, box.width] : [box.width, box.height];
    const image = page.thumbnailOfSizeForBox($.NSMakeSize(WIDTH, (WIDTH * h) / w), $.kPDFDisplayBoxCropBox);
    const bitmap = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
    bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(`${target}/${name}-${number}.apple.png`, true);
  }
  return failed.length ? `Apple can't open: ${failed.join(', ')}` : '';
}
