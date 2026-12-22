// Talks to the server and keeps the searches that are open in this browser tab.

/** True where Footprint runs without a server, inside this page. scripts/build-pages.js makes that version. */
export const inPage = 'inPage' in document.documentElement.dataset;
const inside = inPage ? import('../server/in-page/api.js').catch(() => null) : null;

// ---------------------------------------------------------------- settings (kept in this browser)
const guessCountry = () => {
  try {
    return new Intl.Locale(navigator.language).maximize().region || 'US';
  } catch {
    return 'US';
  }
};
const DEFAULTS = {
  theme: 'system',
  pictures: true,
  calm: false,
  maskTitle: false,
  newTab: false,
  warnUnsaved: true,
  timeline: true,
  map: true,
  lawful: false,
  search: { timeout: 60, crossSearch: true, domainIp: true, emailLocalPart: false, exactName: true, defaultCountry: guessCountry(), save: true },
};
function stored() {
  try {
    return JSON.parse(localStorage.getItem('footprint') || '{}');
  } catch {
    return {};
  }
}
const kept = stored();
export const settings = { ...DEFAULTS, ...kept, search: { ...DEFAULTS.search, ...kept.search } };

export function changeSettings(patch) {
  Object.assign(settings, patch, patch.search && { search: { ...settings.search, ...patch.search } });
  localStorage.setItem('footprint', JSON.stringify(settings));
  applyLook();
}
export function resetSettings() {
  localStorage.removeItem('footprint');
  Object.assign(settings, structuredClone(DEFAULTS));
  applyLook();
}
export function applyLook() {
  const root = document.documentElement;
  if (settings.theme === 'system') root.removeAttribute('data-theme');
  else root.dataset.theme = settings.theme;
  root.toggleAttribute('data-calm', settings.calm);
}
export const showPictures = () => settings.pictures && !settings.calm;

// ---------------------------------------------------------------- requests
export class SignedOut extends Error {}
const [AWAY, WHAT_TO_DO] = inPage ? ['Part of Footprint did not load', 'Check your connection, then try again.'] : ['Footprint is not answering', 'Start it again, or open its GitHub codespace again if it runs there.'];
/** Footprint itself did not answer. */
export class Unreachable extends Error {
  constructor(title = AWAY, help = WHAT_TO_DO) {
    super(`${title}. ${help}`);
    Object.assign(this, { title, help });
  }
}

async function askThisPage(path, method, body) {
  const local = await inside;
  if (!local) throw new Unreachable();
  return local.api(path, method, body);
}

export async function api(path, method = 'GET', body) {
  if (inPage) return askThisPage(path, method, body);
  let r;
  let data;
  try {
    r = await fetch(`/api${path}`, { method, redirect: 'manual', headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.type !== 'opaqueredirect') data = await r.json();
  } catch {
    throw new Unreachable();
  }
  // Footprint never sends the page elsewhere. GitHub does, to check the sign-in for a codespace, and only a full page load can follow.
  if (r.type === 'opaqueredirect') throw new Unreachable('Your sign-in has run out', 'Load this page again to renew it.');
  // Footprint always says what is wrong. Any other failure comes from in between, such as GitHub while a codespace is asleep.
  if (!r.ok && !data?.error) throw new Unreachable();
  if (r.status === 401 && path !== '/session') {
    dispatchEvent(new Event('signedout'));
    throw new SignedOut('Sign in first');
  }
  if (!r.ok) throw new Error(data.error);
  return data;
}

/** Where the picture that a search examined can be loaded from. */
export const pictureAddress = async (rec) => rec.query || (inPage ? (await inside).pictureAddress(rec.id) : `/api/searches/${rec.id}/image`);

export const meta = {};
export const loadMeta = async () => Object.assign(meta, await api('/meta'));
export const typeLabel = (t) => meta.type_labels?.[t] || t;
export const TYPE_ICON = { email: 'mail', phone: 'phone', username: 'at', name: 'user', image: 'image', domain: 'globe', ip: 'server', wallet: 'wallet', darkweb: 'mask' };

// ---------------------------------------------------------------- open searches
const records = new Map(); // id -> record, as far as it has arrived
const listeners = new Set();
/** Call fn(id) whenever a search changes. Returns a function that stops it. */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = (id) => [...listeners].forEach((fn) => fn(id));

const readTabs = () => {
  try {
    return JSON.parse(sessionStorage.getItem('footprint.open') || '[]').filter((t) => t?.id);
  } catch {
    return [];
  }
};
export let openTabs = readTabs();
function saveTabs() {
  sessionStorage.setItem('footprint.open', JSON.stringify(openTabs));
  changed(null);
}
export const record = (id) => records.get(id);

/** Load a search and keep it up to date while it runs. */
export async function openSearch(id) {
  let rec = records.get(id);
  if (!rec) {
    rec = await api(`/searches/${id}`);
    if (records.has(id)) return records.get(id);
    records.set(id, rec);
  }
  if (!openTabs.some((t) => t.id === id)) {
    openTabs = [...openTabs, { id, type: rec.type, label: rec.display }];
    saveTabs();
  }
  if (rec.status === 'running') watch();
  return rec;
}

export function closeTab(id) {
  openTabs = openTabs.filter((t) => t.id !== id);
  if (records.get(id)?.status !== 'running') records.delete(id);
  saveTabs();
}
export function closeAllTabs() {
  openTabs = [];
  for (const [id, r] of records) if (r.status !== 'running') records.delete(id);
  saveTabs();
}
/** Searches that exist only on this page: not saved, and not exported yet. Without a server, a running search is one of them. */
export const unsaved = (id) => {
  const r = records.get(id);
  return Boolean(settings.warnUnsaved && r && ((r.options?.save === false && !r.exported) || (inPage && r.status === 'running')));
};

/** Start a search. job: { type?, query, image? } */
export async function startSearch(job) {
  const made = await api('/searches', 'POST', { ...job, options: settings.search });
  await openSearch(made.id);
  return made;
}

export async function removeSearch(id) {
  await api(`/searches/${id}`, 'DELETE');
  records.delete(id);
  openTabs = openTabs.filter((t) => t.id !== id);
  saveTabs();
}
export async function removeAllSearches() {
  await api('/searches', 'DELETE');
  records.clear();
  openTabs = [];
  saveTabs();
}

// One loop asks for news about every running search, however many there are.
let watching = false;
async function watch() {
  if (watching) return;
  watching = true;
  let misses = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, misses > 4 ? 3000 : document.hidden ? 1500 : 600));
    const live = [...records.values()].filter((r) => r.status === 'running');
    if (!live.length) break;
    let news;
    try {
      news = await api(`/updates?c=${live.map((r) => `${r.id}:${r.results.length}`).join(',')}`);
      misses = 0;
    } catch (err) {
      // Say so, but keep asking: the search goes on without this page, and its results are there once Footprint answers.
      if (err instanceof SignedOut || ++misses !== 5) continue;
      for (const r of live) {
        r.trouble = err.message;
        changed(r.id);
      }
      continue;
    }
    for (const r of live) {
      const n = news[r.id];
      if (!n) continue;
      delete r.trouble;
      if (n.missing) Object.assign(r, { status: 'error', error: 'Footprint no longer has this search. It may have been restarted.' });
      else if (n.from === r.results.length) {
        const { results, from, ...rest } = n;
        Object.assign(r, rest);
        r.results.push(...results);
      }
      changed(r.id);
    }
  }
  watching = false;
}
