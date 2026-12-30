// Runs in the browser: draws the pages of one file with ePDF and with pdf.js and measures how far they are apart.
import * as epdf from '/epdf.js';
import * as pdfjs from '/pdfjs/legacy/build/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/legacy/build/pdf.worker.min.mjs';
const HELP = { cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/', verbosity: 0 };
const WIDTH = 700;

const message = (error) => `${error?.name ?? 'Error'}: ${error?.message ?? error}`;

/** The mean of every 5 x 5 pixels: letters a third of a pixel apart count as equal, missing ones don't. */
function blocks(canvas) {
  const w = Math.floor(canvas.width / 5);
  const h = Math.floor(canvas.height / 5);
  const { data } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w * 5, h * 5);
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h * 5; y++) for (let x = 0; x < w * 5; x++) for (let c = 0; c < 3; c++) out[(Math.floor(y / 5) * w + Math.floor(x / 5)) * 3 + c] += data[(y * w * 5 + x) * 4 + c] / 25;
  return { w, h, out };
}

function difference(a, b) {
  if (Math.min(a.width, b.width, a.height, b.height) < 5) return { off: a.width === b.width && a.height === b.height ? 0 : 1, mean: 0 };
  const p = blocks(a);
  const q = blocks(b);
  if (p.w !== q.w || p.h !== q.h) return { off: 1, mean: 255 };
  let off = 0;
  let sum = 0;
  for (let i = 0; i < p.out.length; i += 3) {
    const d = Math.max(Math.abs(p.out[i] - q.out[i]), Math.abs(p.out[i + 1] - q.out[i + 1]), Math.abs(p.out[i + 2] - q.out[i + 2]));
    sum += d;
    if (d > 48) off++;
  }
  return { off: off / (p.w * p.h), mean: sum / (p.w * p.h) };
}

function sideBySide(ours, theirs) {
  const canvas = document.createElement('canvas');
  const h = Math.min(1100, Math.max(ours?.height ?? 0, theirs?.height ?? 0));
  canvas.width = WIDTH * 2 + 10;
  canvas.height = h;
  const context = canvas.getContext('2d');
  context.fillStyle = '#c33';
  context.fillRect(0, 0, canvas.width, h);
  if (ours) context.drawImage(ours, 0, 0);
  if (theirs) context.drawImage(theirs, WIDTH + 10, 0);
  return canvas.toDataURL('image/jpeg', 0.8);
}

/** pdf.js gives up some broken files only after a long time, or never. */
const within = (promise, ms) => Promise.race([promise, new Promise((_, fail) => setTimeout(fail, ms, new Error(`more than ${ms / 1000} seconds`)))]);

globalThis.compare = async (name, most, password, all) => {
  const bytes = new Uint8Array(await (await fetch(`/files/${encodeURIComponent(name)}`)).arrayBuffer());
  const result = { name, pages: [] };
  let doc;
  let file;
  const start = performance.now();
  try {
    file = new epdf.PdfFile(bytes, { password });
    result.ourPages = file.pages.length;
    result.repaired = file.repaired;
  } catch (error) {
    result.ourError = message(error);
  }
  result.openMs = Math.round(performance.now() - start);
  try {
    doc = await within(pdfjs.getDocument({ data: bytes.slice(), password, ...HELP }).promise, 8000);
    result.theirPages = doc.numPages;
  } catch (error) {
    result.theirError = message(error);
  }
  for (let i = 0; i < Math.min(most, Math.max(file?.pages.length ?? 0, doc?.numPages ?? 0)); i++) {
    const page = { page: i + 1 };
    let ours;
    let theirs;
    const began = performance.now();
    try {
      const own = file.pages[i];
      const rendered = await epdf.renderPage(file, own, { scale: WIDTH / epdf.pageSize(own).width });
      ours = rendered.canvas;
      page.missing = rendered.missing;
      page.text = rendered.text.length;
    } catch (error) {
      page.ourError = message(error);
    }
    page.ms = Math.round(performance.now() - began);
    try {
      theirs = await within(drawTheirs(doc, i + 1), 8000);
    } catch (error) {
      page.theirError = message(error);
    }
    if (ours && theirs) Object.assign(page, difference(ours, theirs));
    if (all || (page.off ?? 1) > 0.004) page.picture = sideBySide(ours, theirs);
    result.pages.push(page);
  }
  doc?.destroy?.();
  return result;
};

async function drawTheirs(doc, number) {
  const own = await doc.getPage(number);
  const viewport = own.getViewport({ scale: WIDTH / own.getViewport({ scale: 1 }).width });
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = Math.max(1, Math.round(viewport.height));
  await own.render({ canvas, viewport }).promise;
  return canvas;
}
globalThis.ready = true;
