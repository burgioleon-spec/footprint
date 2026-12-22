// Everything the pages can ask for. The web server (index.js) offers it under /api;
// a page that runs without a server asks for it directly (in-page/api.js).
import { Buffer } from 'node:buffer';
import { getCountries, getCountryCallingCode } from 'libphonenumber-js/max';
import { TYPES, TYPE_LABELS, detectType } from './detect.js';
import { moduleState, startSearch } from './engine.js';
import { geocode } from './geo.js';
import { clearCache } from './http.js';
import { MODULES, getModule } from './modules/index.js';
import { sniff } from './modules/image.js';
import { env, IN_PAGE } from './platform.js';
import { deleteAllSearches, deleteSearch, getBoard, getConfig, listSearches, loadPicture, loadSearch, saveBoard, saveConfig, saveSearch, validId } from './store.js';

const live = new Map(); // id -> Search (running, or recently finished)
export const running = () => [...live.values()].filter((s) => s.status === 'running');

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

// ---- searches
function decodeImage(img) {
  if (!img || !img.data) return null;
  const m = String(img.data).match(/^data:([\w/+.-]+);base64,(.+)$/);
  const buffer = Buffer.from(m ? m[2] : img.data, 'base64');
  if (!buffer.length) throw refuse('The uploaded image is empty');
  if (buffer.length > 25 * 1024 * 1024) throw refuse('Images must be smaller than 25 MB');
  if (!sniff(buffer)) throw refuse('That file is not an image Footprint can read. Use JPEG, PNG, GIF, WebP, HEIC, AVIF, TIFF or BMP.');
  return { buffer, name: String(img.name || 'upload').slice(0, 120), contentType: m?.[1] };
}

export async function createSearch({ type, query, options, image }) {
  const t = type || detectType(query);
  if (!t || !TYPES.includes(t)) throw refuse('Could not tell what kind of query this is. Pick a search type.');
  const config = await getConfig();
  let search;
  try {
    search = startSearch({
      type: t,
      query,
      options,
      image: t === 'image' ? decodeImage(image) : null,
      env,
      config,
      onFinish: async (s) => {
        // A search that was deleted while it ran is no longer listed as live, and stays deleted.
        if (s.options.save && live.get(s.id) === s) {
          try {
            await saveSearch(s.toJSON(), s.imageBuffer);
          } catch (err) {
            console.error('Could not save search', s.id, err.message);
          }
        }
        // Keep finished searches in memory briefly for late subscribers.
        setTimeout(() => live.delete(s.id), s.options.save ? 10 * 60e3 : 60 * 60e3).unref?.();
      },
    });
  } catch (err) {
    err.status = 400;
    throw err;
  }
  live.set(search.id, search);
  return search;
}

/** The picture that a search examined, or null. */
export async function pictureOf(id) {
  const buffer = live.get(id)?.imageBuffer || (await loadPicture(id));
  // Only real image types are named, so an uploaded HTML or SVG file can never run as a page.
  return buffer ? { buffer, type: sniff(buffer) || 'application/octet-stream' } : null;
}

// ---- what this Footprint can do
const COUNTRIES = Object.fromEntries(getCountries().map((c) => [c, getCountryCallingCode(c)]));
export async function about() {
  const config = await getConfig();
  const counts = Object.fromEntries(TYPES.map((t) => [t, MODULES.filter((m) => m.types.includes(t) && moduleState(m, env, config).runnable).length]));
  return { name: 'Footprint', types: TYPES, type_labels: TYPE_LABELS, module_counts: counts, total_modules: MODULES.length, countries: COUNTRIES };
}

/** "METHOD /address": (parts of the address, what was sent, what follows the "?") => the answer. */
export const ANSWERS = {
  'GET /modules': async () => {
    const config = await getConfig();
    return MODULES.map((m) => {
      const st = moduleState(m, env, config);
      return { id: m.id, name: m.name, category: m.category, types: m.types, kind: m.kind, reliable: m.reliable, requires: m.requires, missing: st.missing, enabled: st.enabled, runnable: st.runnable };
    });
  },
  'PUT /modules/:id': async ({ id }, body) => {
    const mod = getModule(id);
    if (!mod) throw refuse('No such module', 404);
    const config = await getConfig();
    const disabled = new Set(config.disabled);
    if (body?.enabled === false) disabled.add(mod.id);
    else disabled.delete(mod.id);
    await saveConfig({ ...config, disabled: [...disabled] });
    return { id: mod.id, enabled: !disabled.has(mod.id) };
  },
  'POST /detect': async (_, body) => ({ type: detectType(body?.query) }),

  'POST /searches': async (_, body) => {
    const s = await createSearch(body || {});
    return { id: s.id, type: s.type, display: s.display };
  },
  'GET /searches': async () => {
    const saved = await listSearches();
    const now = running().map((s) => {
      const j = s.toJSON();
      return { id: j.id, type: j.type, type_label: j.type_label, display: j.display, query: j.query, status: j.status, created_at: j.created_at, summary: j.summary, pictures: [] };
    });
    const ids = new Set(now.map((r) => r.id));
    return [...now, ...saved.filter((s) => !ids.has(s.id))];
  },
  'GET /searches/:id': async ({ id }) => {
    const rec = live.get(id)?.toJSON() || (await loadSearch(id));
    if (!rec) throw refuse(IN_PAGE ? 'This search is not stored in this browser. A search stops when its page is closed or loaded again before it has finished.' : 'Search not found', 404);
    return rec;
  },
  // New results since the page last asked, for any number of running searches at once.
  // ?c=<id>:<results already received>,<id>:<n>...
  'GET /updates': async (_, __, { c }) => {
    const out = {};
    for (const part of String(c || '').split(',').slice(0, 60)) {
      const [id, n] = part.split(':');
      if (!validId(id)) continue;
      const rec = live.get(id)?.toJSON() || (await loadSearch(id));
      if (!rec) {
        out[id] = { missing: true };
        continue;
      }
      const { results, ...rest } = rec;
      const from = Math.max(0, Number(n) || 0);
      out[id] = { ...rest, from, results: results.slice(from) };
    }
    return out;
  },
  'POST /searches/:id/cancel': async ({ id }) => {
    const s = live.get(id);
    if (!s) throw refuse('Search not running', 404);
    s.cancel();
    return { ok: true };
  },
  'DELETE /searches/:id': async ({ id }) => {
    if (!validId(id)) throw refuse('Bad id');
    live.get(id)?.cancel();
    live.delete(id);
    await deleteSearch(id);
    return { ok: true };
  },
  'DELETE /searches': async () => {
    for (const s of live.values()) s.cancel();
    live.clear();
    await deleteAllSearches();
    return { ok: true };
  },

  // The board (link chart)
  'GET /board': async () => getBoard(),
  'PUT /board': async (_, body) => {
    const { nodes, edges } = body || {};
    if (!Array.isArray(nodes) || !Array.isArray(edges)) throw refuse('A board needs nodes and edges');
    if (nodes.length > 2000 || edges.length > 6000) throw refuse('That board is too large (2,000 items at most)', 413);
    await saveBoard({ nodes, edges });
    return { ok: true };
  },

  'POST /geocode': async (_, body) => geocode(Array.isArray(body?.queries) ? body.queries.filter((q) => typeof q === 'string') : []),
  'POST /cache/clear': async () => ({ cleared: clearCache() }),
};
