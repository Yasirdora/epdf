#!/usr/bin/env node
/** node compare/inspect.mjs <file.pdf> [page] [object number]: shows a page's dictionary and content, or one object, the way ePDF reads it. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const [path, number = '1', object] = process.argv.slice(2);
const entry = join(dirname(fileURLToPath(import.meta.url)), '../src/index.ts');
const bundle = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, platform: 'node' });
const { Dict, Name, PdfFile, PdfString, Ref, Stream } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const file = new PdfFile(new Uint8Array(readFileSync(path)));
const show = (value, depth = 0) =>
  value instanceof Ref ? `${value.num} ${value.gen} R${depth < 5 ? `=${show(file.resolve(value), depth + 1)}` : ''}`
  : value instanceof Name ? `/${value.name}`
  : value instanceof PdfString ? `(${value.latin1.slice(0, 40).replace(/[^ -~]/g, '.')})`
  : value instanceof Stream ? `${show(value.dict, depth)} stream[${value.raw.length}]`
  : value instanceof Dict ? `<<${[...value.entries].filter(([key]) => key !== 'Parent').map(([key, item]) => `/${key} ${show(item, depth + 1)}`).join(' ')}>>`
  : Array.isArray(value) ? `[${value.slice(0, 24).map((item) => show(item, depth + 1)).join(' ')}${value.length > 24 ? ' …' : ''}]`
  : String(value);
const text = (bytes) => Buffer.from(bytes).toString('latin1').replace(/[^\n -~]/g, '.');

if (object) {
  const value = file.object(Number(object));
  console.log(show(value));
  if (value instanceof Stream) console.log(text(file.data(value)).slice(0, 4000));
} else {
  const page = file.pages[Number(number) - 1];
  console.log(show(page.dict).slice(0, 6000));
  const contents = page.dict.get('Contents');
  for (const item of Array.isArray(contents) ? contents : [contents]) console.log(`---\n${text(file.data(file.resolve(item))).slice(0, 2500)}`);
}
