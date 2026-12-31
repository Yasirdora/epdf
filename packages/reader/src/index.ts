/**
 * @epdf/reader: opens PDFs that others made, shows their pages on a canvas,
 * and adds to them without changing a byte of what is there.
 */
export { PdfFile, NotPdf } from './file.js';
export type { OpenOptions, Page } from './file.js';
export { PasswordNeeded } from './crypt.js';
export { renderPage } from './render.js';
export type { Rendered, RenderOptions } from './render.js';
export { pageMatrix, pageSize } from './matrix.js';
export type { Matrix } from './matrix.js';
export { addMarks, measureText, signatureFields, hasDigitalSignature, certification, TEXT_BASELINE, TEXT_HEIGHT } from './marks.js';
export type { Ink, InkLine, Lifted, Mark, MarkOptions, Rgb, SignatureField, Text } from './marks.js';
export { Update } from './update.js';
export { Dict, Name, PdfString, Ref, Stream } from './objects.js';
export type { PdfValue } from './objects.js';
