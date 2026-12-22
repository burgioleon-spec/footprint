// Turns place names from profiles ("Berlin, Germany") into map coordinates using
// OpenStreetMap Nominatim (max one request per second, answers are kept).
import { loadPlaces, savePlaces } from './store.js';
import { request } from './http.js';

let cache = null;
let dirty = false;

async function load() {
  cache ??= new Map(Object.entries(await loadPlaces()));
  return cache;
}

async function persist() {
  if (!dirty) return;
  dirty = false;
  await savePlaces(Object.fromEntries([...cache].slice(-5000)));
}

const norm = (q) => String(q || '').trim().toLowerCase().replace(/\s+/g, ' ');

// Strings that are not places.
const JUNK = /^(earth|world|internet|online|remote|everywhere|nowhere|here|home|planet earth|the internet|cyberspace|worldwide|global|n\/?a|none|unknown|\?+|-+)$/i;

export async function geocode(queries) {
  const c = await load();
  const out = {};
  for (const raw of queries.slice(0, 30)) {
    const q = norm(raw);
    if (!q || q.length < 2 || q.length > 120 || JUNK.test(q) || /https?:|@|#/.test(q)) {
      out[raw] = null;
      continue;
    }
    if (c.has(q)) {
      out[raw] = c.get(q);
      continue;
    }
    try {
      // OpenStreetMap wants to know which website or program asks.
      const r = await request(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=1&accept-language=en`, { timeout: 10000, referrerPolicy: 'origin' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const hit = JSON.parse(r.text)[0];
      const val = hit ? { lat: Number(hit.lat), lng: Number(hit.lon), label: hit.display_name, kind: hit.addresstype || hit.type } : null;
      c.set(q, val);
      dirty = true;
      out[raw] = val;
    } catch {
      out[raw] = { failed: true };
    }
  }
  persist().catch(() => {});
  return out;
}
