// Answers the requests of the pages without a server, from inside the page itself.
import { ANSWERS, about, pictureOf } from '../service.js';

// Written into the page by scripts/build-pages.js.
const { version, code, sources } = document.documentElement.dataset;

const table = Object.entries(ANSWERS).map(([request, answer]) => {
  const [method, address] = request.split(' ');
  return { method, answer, address: new RegExp(`^${address.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`) };
});

export async function api(path, method = 'GET', body) {
  const [address, query] = path.split('?');
  if (address === '/meta') return { ...(await about()), version, code, full_version_modules: Number(sources), access_key_required: false, signed_in: true };
  for (const t of table) {
    const m = t.method === method && t.address.exec(address);
    // A copy, just as if it had travelled: the page may change what it gets, and the search goes on using the original.
    if (m) return JSON.parse(JSON.stringify(await t.answer({ ...m.groups }, body, Object.fromEntries(new URLSearchParams(query)))));
  }
  throw new Error('Not found');
}

/** An address under which this page can show the picture that a search examined. */
export async function pictureAddress(id) {
  const p = await pictureOf(id);
  return p ? URL.createObjectURL(new Blob([p.buffer], { type: p.type })) : '';
}
