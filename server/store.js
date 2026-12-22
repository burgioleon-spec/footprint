// Local storage: saved searches (data/searches/*.json), uploaded images and settings.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// DATA_DIR can point somewhere else, for example an encrypted drive. It is read from .env before this file loads.
export const DATA = process.env.DATA_DIR ? path.resolve(ROOT, process.env.DATA_DIR) : path.join(ROOT, 'data');
const SEARCHES = path.join(DATA, 'searches');
const UPLOADS = path.join(DATA, 'uploads');
const INDEX = path.join(DATA, 'index.json');
const CONFIG = path.join(DATA, 'config.json');
const BOARD = path.join(DATA, 'board.json');

export const validId = (id) => typeof id === 'string' && /^[a-z0-9]{8,32}$/.test(id);

async function ensureDirs() {
  await fs.mkdir(SEARCHES, { recursive: true });
  await fs.mkdir(UPLOADS, { recursive: true });
}

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// Serialise index updates so concurrent saves do not clobber each other.
let indexLock = Promise.resolve();
function withIndex(fn) {
  const next = indexLock.then(async () => {
    const index = await readJson(INDEX, []);
    const out = await fn(index);
    await writeAtomic(INDEX, JSON.stringify(out.index ?? index));
    return out.value;
  });
  indexLock = next.catch(() => {});
  return next;
}

export function summaryOf(rec) {
  return {
    id: rec.id,
    type: rec.type,
    type_label: rec.type_label,
    display: rec.display,
    query: rec.query,
    status: rec.status,
    created_at: rec.created_at,
    finished_at: rec.finished_at,
    summary: rec.summary,
    pictures: [...new Set(rec.results.flatMap((r) => (r.status === 'found' && r.kind === 'account' ? r.front_schemas.map((f) => f.image) : [])).filter(Boolean))].slice(0, 4),
  };
}

export async function saveSearch(rec, imageBuffer) {
  await ensureDirs();
  if (!validId(rec.id)) throw new Error('Bad id');
  if (imageBuffer) {
    await fs.writeFile(path.join(UPLOADS, `${rec.id}.bin`), imageBuffer);
    rec.image = { ...(rec.image || {}), stored: true };
  }
  await writeAtomic(path.join(SEARCHES, `${rec.id}.json`), JSON.stringify(rec));
  await withIndex(async (index) => ({ index: [summaryOf(rec), ...index.filter((x) => x.id !== rec.id)].slice(0, 5000) }));
}

export async function loadSearch(id) {
  if (!validId(id)) return null;
  return readJson(path.join(SEARCHES, `${id}.json`), null);
}

export async function listSearches() {
  return readJson(INDEX, []);
}

export async function imagePath(id) {
  if (!validId(id)) return null;
  const p = path.join(UPLOADS, `${id}.bin`);
  try {
    await fs.access(p);
    return p;
  } catch {
    return null;
  }
}

export async function deleteSearch(id) {
  if (!validId(id)) return false;
  await fs.rm(path.join(SEARCHES, `${id}.json`), { force: true });
  await fs.rm(path.join(UPLOADS, `${id}.bin`), { force: true });
  await withIndex(async (index) => ({ index: index.filter((x) => x.id !== id) }));
  return true;
}

export async function deleteAllSearches() {
  await fs.rm(SEARCHES, { recursive: true, force: true });
  await fs.rm(UPLOADS, { recursive: true, force: true });
  await ensureDirs();
  await withIndex(async () => ({ index: [] }));
}

export const getBoard = () => readJson(BOARD, { nodes: [], edges: [] });

export async function saveBoard(board) {
  await fs.mkdir(DATA, { recursive: true });
  await writeAtomic(BOARD, JSON.stringify(board));
}

export async function getConfig() {
  return { disabled: [], ...(await readJson(CONFIG, {})) };
}

export async function saveConfig(cfg) {
  await fs.mkdir(DATA, { recursive: true });
  await writeAtomic(CONFIG, JSON.stringify(cfg, null, 2));
}
