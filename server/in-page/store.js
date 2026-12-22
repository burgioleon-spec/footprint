// Saved searches, pictures, the board and settings, kept in this browser (IndexedDB).
// Same functions as ../store.js, which keeps them in files.
import { summaryOf } from '../spec.js';
import { Buffer } from './node.js';

const SHELVES = ['searches', 'list', 'pictures', 'other'];

const database = new Promise((ok, fail) => {
  const r = indexedDB.open('footprint', 1);
  r.onupgradeneeded = () => SHELVES.forEach((name) => r.result.createObjectStore(name));
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
  r.onblocked = () => fail(new Error('blocked'));
}).catch((err) => {
  // Some private windows allow no storage. Searches still work there, until the page is closed.
  console.warn('Footprint cannot store anything in this browser:', err?.message);
  return null;
});
const memory = Object.fromEntries(SHELVES.map((name) => [name, new Map()]));

/** Run one step on one shelf. fn gets the shelf and returns a request, whose result is the answer. */
async function on(shelf, mode, fn, plain) {
  const db = await database;
  if (!db) return plain(memory[shelf]);
  return new Promise((ok, fail) => {
    const t = db.transaction(shelf, mode);
    const request = fn(t.objectStore(shelf));
    t.oncomplete = () => ok(request.result);
    t.onerror = t.onabort = () => fail(new Error(t.error?.name === 'QuotaExceededError' ? 'This browser has no room left for Footprint' : `This browser could not store that (${t.error?.name})`));
  });
}
const get = (shelf, key) => on(shelf, 'readonly', (s) => s.get(key), (m) => m.get(key));
const put = (shelf, key, value) => on(shelf, 'readwrite', (s) => s.put(value, key), (m) => m.set(key, value));
const remove = (shelf, key) => on(shelf, 'readwrite', (s) => s.delete(key), (m) => m.delete(key));
const empty = (shelf) => on(shelf, 'readwrite', (s) => s.clear(), (m) => m.clear());
const all = (shelf) => on(shelf, 'readonly', (s) => s.getAll(), (m) => [...m.values()]);

export const validId = (id) => typeof id === 'string' && /^[a-z0-9]{8,32}$/.test(id);

export async function saveSearch(rec, imageBuffer) {
  if (imageBuffer) {
    await put('pictures', rec.id, new Uint8Array(imageBuffer));
    rec.image = { ...(rec.image || {}), stored: true };
  }
  const plain = JSON.parse(JSON.stringify(rec));
  await put('searches', rec.id, plain);
  await put('list', rec.id, summaryOf(plain));
}

export const loadSearch = async (id) => (await get('searches', id)) || null;
export const listSearches = async () => (await all('list')).sort((a, b) => b.created_at.localeCompare(a.created_at));

export async function loadPicture(id) {
  const bytes = await get('pictures', id);
  return bytes ? Buffer.from(bytes) : null;
}

export async function deleteSearch(id) {
  for (const shelf of ['list', 'searches', 'pictures']) await remove(shelf, id);
  return true;
}
export async function deleteAllSearches() {
  for (const shelf of ['list', 'searches', 'pictures']) await empty(shelf);
}

export const getBoard = async () => (await get('other', 'board')) || { nodes: [], edges: [] };
export const saveBoard = (board) => put('other', 'board', JSON.parse(JSON.stringify(board)));
export const getConfig = async () => ({ disabled: [], ...(await get('other', 'config')) });
export const saveConfig = (config) => put('other', 'config', config);
export const loadPlaces = async () => (await get('other', 'places')) || {};
export const savePlaces = (places) => put('other', 'places', places);
