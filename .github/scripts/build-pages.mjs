import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [output, revision] = process.argv.slice(2);
if (!output || !/^[a-f0-9]{7,64}$/.test(revision ?? '')) {
  throw new Error('Usage: node .github/scripts/build-pages.mjs <output directory> <commit SHA>');
}

// Pages caches each URL independently. Use the same release identifier throughout the import graph.
const revisioned = (text, pattern) => text.replace(pattern,
  (_, prefix, quote, path) => `${prefix}${quote}${path}?v=${revision}${quote}`);
const modules = /((?:\bfrom|\bimport)\s+)(['"])(\.{1,2}\/[^'"\r\n]+\.mjs)\2/g;
const styles = /(\bhref=)(['"])(\.\/src\/[^'"\r\n]+\.css)\2/g;
const source = join(output, 'src');
await mkdir(source, { recursive: true });
await Promise.all(['domain', 'ui', 'vendor'].map(folder => cp(join('src', folder), join(source, folder), { recursive: true })));

for (const folder of ['domain', 'ui']) {
  const directory = join(source, folder);
  const files = await readdir(directory, { recursive: true });
  await Promise.all(files.filter(file => file.endsWith('.mjs')).map(async file => {
    const path = join(directory, file);
    await writeFile(path, revisioned(await readFile(path, 'utf8'), modules));
  }));
}
const html = await readFile('index.html', 'utf8');
await writeFile(join(output, 'index.html'), revisioned(revisioned(html, modules), styles));
await writeFile(join(output, '.nojekyll'), '');
