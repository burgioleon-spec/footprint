// Builds the version of Footprint that needs no server, for GitHub Pages or any other web space.
//   npm run build:pages              writes it to the folder "dist"
//   npm run build:pages -- --open    also shows it at http://localhost:3001
// The searches are the same files that the server uses. An import map in the page swaps the few
// that need Node.js for their counterparts in server/in-page/.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { SOURCES } from '../server/in-page/sources.js';
import { MODULES } from '../server/modules/index.js';
import { ROOT } from '../server/store.js';

const DIST = path.join(ROOT, 'dist');
const { version, repository } = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));

const SWAP = {
  './server/dns.js': './server/in-page/dns.js',
  './server/platform.js': './server/in-page/platform.js',
  './server/store.js': './server/in-page/store.js',
  ...Object.fromEntries(['buffer', 'crypto', 'events', 'net', 'tls', 'url'].map((name) => [`node:${name}`, './server/in-page/node.js'])),
  'libphonenumber-js/max': './server/in-page/phone.js',
  exifr: './vendor/exifr/full.esm.js',
};

const files = new Map(); // name in the website -> content
const slashes = (p) => p.split(path.sep).join('/');
async function take(from, to, keep = () => true) {
  for (const e of await fs.readdir(path.join(ROOT, from), { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const name = slashes(path.relative(path.join(ROOT, from), path.join(e.parentPath, e.name)));
    if (keep(name)) files.set(to + name, await fs.readFile(path.join(e.parentPath, e.name)));
  }
}
const licence = (name) => /^licen[sc]e(\.\w+)?$/i.test(name);

await take('public', '');
await take('server', 'server/', (name) => name !== 'index.js' && !(`./server/${name}` in SWAP));
await take('node_modules/exifr/dist', 'vendor/exifr/', (name) => name === 'full.esm.js');
await take('node_modules/exifr', 'vendor/exifr/', licence);
await take('node_modules/libphonenumber-js/bundle', 'vendor/libphonenumber/', (name) => name === 'libphonenumber-max.js');
await take('node_modules/libphonenumber-js', 'vendor/libphonenumber/', licence);
await take('node_modules/leaflet/dist', 'vendor/leaflet/', (name) => ['leaflet-src.esm.js', 'leaflet.css'].includes(name) || name.startsWith('images/'));
await take('node_modules/leaflet', 'vendor/leaflet/', licence);
const css = String(files.get('css/app.css'));
for (const [name, pack] of [['bricolage', '@fontsource-variable/bricolage-grotesque'], ['plex-sans', '@fontsource/ibm-plex-sans'], ['plex-mono', '@fontsource/ibm-plex-mono']]) {
  await take(`node_modules/${pack}/files`, `vendor/fonts/${name}/`, (file) => css.includes(`vendor/fonts/${name}/${file})`));
  await take(`node_modules/${pack}`, `vendor/fonts/${name}/`, licence);
}

// ---- stop here if the page would miss a file
const problems = [];
const ids = new Set(MODULES.map((m) => m.id));
for (const id of SOURCES) if (!ids.has(id)) problems.push(`server/in-page/sources.js names "${id}", which is not a source`);
for (const [name, content] of files) {
  if (name.startsWith('vendor/') || !/\.(js|css)$/.test(name)) continue;
  const wanted = name.endsWith('.css') ? /url\(([^)#]+)\)/g : /^(?:import|export)\b(?:[^'"]*\bfrom)? '([^']+)'|\bimport\('([^']+)'\)/gm;
  for (const [, now, later] of String(content).matchAll(wanted)) {
    const what = now || later;
    if (what.startsWith('data:')) continue;
    const at = what.startsWith('.') ? `./${path.posix.join(path.posix.dirname(name), what)}` : what;
    if (!files.has((SWAP[at] || at).slice(2))) problems.push(`${name} needs ${what}, which is not part of the website`);
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

// ---- everything goes into a folder named after its content, so a browser never mixes files of two versions
const index = String(files.get('index.html'));
files.delete('index.html');
const digest = createHash('sha256');
for (const name of [...files.keys()].sort()) digest.update(`${name}\n`).update(files.get(name));
const folder = `v-${digest.digest('hex').slice(0, 10)}`;

const inFolder = (address) => (address.startsWith('./') ? `./${folder}/${address.slice(2)}` : address);
const map = JSON.stringify({ imports: Object.fromEntries(Object.entries(SWAP).map(([from, to]) => [inFolder(from), inFolder(to)])) });
const policy = [
  "default-src 'self'",
  `script-src 'self' 'sha256-${createHash('sha256').update(map).digest('base64')}'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "connect-src 'self' https:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const page = index
  .replace('<html ', `<html data-in-page data-version="${version}" data-code="${repository}" data-sources="${MODULES.length}" `)
  .replace('<meta charset="utf-8">', (tag) => `${tag}\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">\n<script type="importmap">${map}</script>`)
  .replace(/ (href|src)="(?!\w+:)([^"]+)"/g, ` $1="${folder}/$2"`);

await fs.rm(DIST, { recursive: true, force: true });
for (const [name, content] of [['index.html', page], ...[...files].map(([n, c]) => [`${folder}/${n}`, c])]) {
  const to = path.join(DIST, name);
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.writeFile(to, content);
}
const size = [...files.values()].reduce((n, c) => n + c.length, page.length);
console.log(`dist: ${files.size + 1} files, ${(size / 1e6).toFixed(1)} MB, ${SOURCES.size} of ${MODULES.length} sources`);

if (process.argv.includes('--open')) {
  express().use(express.static(DIST, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') })).listen(3001, '127.0.0.1', () => console.log('Open http://localhost:3001'));
}
