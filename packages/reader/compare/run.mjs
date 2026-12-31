#!/usr/bin/env node
/**
 * node compare/run.mjs <folder with PDFs> <folder for the results> [pages of each file] [parts of names, with commas]
 *
 * Draws every page with ePDF and with Mozilla's pdf.js in a real Chrome and
 * writes results.json, a summary, and a picture of every page that differs
 * (PICTURES=1: of every page).
 * pdf.js is only the yardstick here; ePDF itself holds none of it.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const [folder, target, most = '3', only = ''] = process.argv.slice(2);
if (!folder || !target) {
  console.error('node compare/run.mjs <folder with PDFs> <folder for the results> [pages] [parts of names, with commas]');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const pdfjs = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LIMIT = 25_000;
const TABS = Math.max(2, Math.min(5, availableParallelism() - 3));
/** Test files whose password is known. */
const PASSWORDS = JSON.parse(readFileSync(join(here, 'passwords.json'), 'utf8'));

const bundle = await build({ entryPoints: [join(here, '../src/index.ts')], bundle: true, format: 'esm', write: false, target: 'es2022' });
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://here').pathname);
  try {
    const body = path === '/' ? '<!doctype html><meta charset="utf-8"><script type="module" src="/page.js"></script>'
      : path === '/epdf.js' ? bundle.outputFiles[0].contents
      : path === '/page.js' ? readFileSync(join(here, 'page.js'))
      : path.startsWith('/pdfjs/') ? readFileSync(join(pdfjs, path.slice(7)))
      : path.startsWith('/files/') ? readFileSync(join(folder, basename(path)))
      : undefined;
    if (body === undefined) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': path === '/' ? 'text/html' : (TYPES[extname(path)] ?? 'application/octet-stream') }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/`;

const profile = mkdtempSync(join(tmpdir(), 'epdf-compare-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu'], { stdio: ['ignore', 'ignore', 'pipe'] });
const endpoint = await new Promise((done) => chrome.stderr.on('data', (data) => /ws:\/\/\S+/.exec(String(data)) && done(/ws:\/\/\S+/.exec(String(data))[0])));

/** One connection to Chrome's DevTools: call(method, params) and its answer. */
async function connect(address) {
  const socket = new WebSocket(address);
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)));
  const waiting = new Map();
  let number = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    waiting.get(id)?.(error ? { error } : result);
    waiting.delete(id);
  };
  return { call: (method, params = {}) => new Promise((done) => (waiting.set(++number, done), socket.send(JSON.stringify({ id: number, method, params })))), close: () => socket.close() };
}
const browser = await connect(endpoint);

/** A window of its own: a hidden tab draws no frames, and pdf.js waits for them. */
async function tab() {
  const { targetId } = await browser.call('Target.createTarget', { url, newWindow: true });
  const connection = await connect(endpoint.replace(/\/devtools\/.*/, `/devtools/page/${targetId}`));
  const evaluate = async (expression) => {
    const { result, exceptionDetails, error } = await connection.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (error || exceptionDetails) throw new Error(error?.message ?? exceptionDetails.exception?.description);
    return result.value;
  };
  while (!(await evaluate('globalThis.ready === true'))) await new Promise((done) => setTimeout(done, 50));
  return { evaluate, close: async () => (await browser.call('Target.closeTarget', { targetId }), connection.close()) };
}

const names = readdirSync(folder).filter((name) => name.endsWith('.pdf') && only.split(',').some((part) => name.includes(part))).sort();
const results = [];
mkdirSync(target, { recursive: true });
await Promise.all(Array.from({ length: Math.min(TABS, names.length) }, async () => {
  let current = await tab();
  for (let name = names.shift(); name; name = names.shift()) {
    const late = new Promise((done) => setTimeout(done, LIMIT, 'late'));
    const work = current.evaluate(`compare(${JSON.stringify(name)}, ${Number(most)}, ${JSON.stringify(PASSWORDS[name])}, ${Boolean(process.env.PICTURES)})`).catch((error) => ({ name, pages: [], crash: String(error.message).slice(0, 300) }));
    const result = await Promise.race([work, late]);
    results.push(result === 'late' ? { name, pages: [], crash: `more than ${LIMIT / 1000} seconds` } : result);
    if (result === 'late' || result.crash) {
      await current.close();
      current = await tab();
    }
  }
}));
server.close();
chrome.once('exit', () => rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
chrome.kill();

for (const result of results) for (const page of result.pages) {
  if (!page.picture) continue;
  writeFileSync(join(target, `${result.name.replace(/\.pdf$/, '')}-${page.page}.jpg`), Buffer.from(page.picture.split(',')[1], 'base64'));
  page.picture = true;
}
results.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(join(target, 'results.json'), JSON.stringify(results, null, 1));

const pages = results.flatMap(({ name, pages: list }) => list.map((page) => ({ name, ...page })));
const measured = pages.filter(({ off }) => off !== undefined);
const share = (limit) => `${((measured.filter(({ off }) => off <= limit).length / measured.length) * 100).toFixed(1)} %`;
const only1 = (key, other) => results.filter((result) => result[key] && !result[other]).length;
console.log([
  `${results.length} files, ${measured.length} pages drawn by both`,
  `equal (at most 0.4 % of the page differs): ${share(0.004)}`,
  `close (at most 2 %): ${share(0.02)}`,
  `ePDF can't open, pdf.js can: ${only1('ourError', 'theirError')} · the other way round: ${only1('theirError', 'ourError')} · stopped: ${results.filter(({ crash }) => crash).length}`,
  `slowest pages: ${[...pages].sort((a, b) => b.ms - a.ms).slice(0, 8).map(({ name, page, ms }) => `${name.replace('.pdf', '')} ${page} (${ms} ms)`).join(', ')}`,
  `pages with something reported as missing: ${pages.filter(({ missing }) => missing?.length).length}`,
  `pages that differ by more than 2 % and report nothing: ${measured.filter(({ off, missing }) => off > 0.02 && !missing?.length).length}`,
].join('\n'));
