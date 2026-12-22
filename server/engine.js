// Search engine: runs every applicable module in parallel, streams results as they finish,
// and runs follow-up searches (for example a domain's IP address) when the options allow it.
import { EventEmitter } from 'node:events';
import { MODULES } from './modules/index.js';
import { createHttp, fetchPublic } from './http.js';
import { sniff } from './modules/image.js';
import { buildResult } from './spec.js';
import { normalizeQuery, TYPE_LABELS } from './detect.js';

const PER_SEARCH_CONCURRENCY = 24;
const GLOBAL_CONCURRENCY = 64;
const DEFAULT_MODULE_TIMEOUT = 20000;

// ---- global slot limiter, so bulk searches do not open hundreds of connections at once
let active = 0;
const waiting = [];
async function acquire() {
  if (active < GLOBAL_CONCURRENCY) {
    active++;
    return;
  }
  await new Promise((r) => waiting.push(r));
  active++;
}
function release() {
  active--;
  const next = waiting.shift();
  if (next) next();
}

const ID_LETTERS = 'abcdefghijklmnopqrstuvwxyz234567';
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => ID_LETTERS[n % 32]).join('');

export function sanitizeOptions(o = {}) {
  const timeout = Math.min(80, Math.max(25, Number(o.timeout) || 60));
  return {
    timeout,
    crossSearch: o.crossSearch !== false,
    domainIp: o.domainIp !== false,
    emailLocalPart: o.emailLocalPart === true,
    exactName: o.exactName !== false,
    defaultCountry: /^[A-Za-z]{2}$/.test(o.defaultCountry || '') ? o.defaultCountry.toUpperCase() : 'US',
    save: o.save !== false,
  };
}

export function moduleState(mod, env, config) {
  const missing = (mod.requires || []).filter((k) => !env[k]);
  const enabled = !(config.disabled || []).includes(mod.id);
  return { enabled, missing, runnable: enabled && missing.length === 0 };
}

/** Says what went wrong, and names the setting to check when a source refused the user's own key. */
function explain(err, keys) {
  const names = [...keys].join(' and ');
  if (names && err?.status === 401) return `The source refused your key (HTTP 401). Check ${names} in .env`;
  if (names && err?.status === 403) return `The source refused the request (HTTP 403). Check ${names} in .env, and the limits of your account there`;
  return String(err?.message || err).replace(/\s+/g, ' ').slice(0, 220);
}

const ROLE_WORDS = new Set('admin administrator info contact support sales hello help office team billing abuse postmaster hostmaster webmaster noreply no-reply security privacy legal marketing press media jobs careers hr accounts enquiries inquiries service feedback news newsletter mail email test user'.split(' '));

class Search extends EventEmitter {
  constructor(init) {
    super();
    Object.assign(this, init);
    this.setMaxListeners(100);
    this.results = [];
    this.status = 'running';
    this.created_at = new Date().toISOString();
    this.finished_at = null;
    this.total = 0;
    this.completed = 0;
    this.controller = new AbortController();
  }

  add(result) {
    this.results.push(result);
    this.completed++;
    this.emit('result', result);
    this.emit('progress', { total: this.total, completed: this.completed });
  }

  cancel() {
    if (this.status !== 'running') return;
    this.stopped = true;
    this.controller.abort();
  }

  toJSON() {
    return {
      id: this.id,
      type: this.type,
      type_label: TYPE_LABELS[this.type],
      query: this.query,
      display: this.display,
      meta: this.meta,
      options: this.options,
      status: this.status,
      error: this.error || null,
      created_at: this.created_at,
      finished_at: this.finished_at,
      elapsed_ms: this.finished_at ? new Date(this.finished_at) - new Date(this.created_at) : Date.now() - new Date(this.created_at),
      total: this.total,
      completed: this.completed,
      image: this.imageInfo || null,
      summary: summarize(this.results),
      results: this.results,
    };
  }
}

export function summarize(results) {
  const s = { found: 0, accounts: 0, analysis: 0, links: 0, not_found: 0, errors: 0, skipped: 0, modules: results.length };
  for (const r of results) {
    if (r.status === 'found') {
      s.found++;
      if (r.kind === 'links') s.links++;
      else if (r.kind === 'analysis') s.analysis++;
      else s.accounts += Math.max(1, r.spec_format.length);
    } else if (r.status === 'not_found') s.not_found++;
    else if (r.status === 'error') s.errors++;
    else s.skipped++;
  }
  return s;
}

/**
 * Validate and start a search. Returns the Search immediately; results stream via events.
 * @param {{type:string, query:string, options?:object, image?:{buffer:Buffer,name:string}|null, env:object, config:object, onFinish?:(s)=>void}} p
 */
export function startSearch({ type, query, options, image, env, config, onFinish }) {
  const opts = sanitizeOptions(options);
  if (type === 'image' && !image && !query) throw new Error('Upload an image or give an image URL');
  const norm = normalizeQuery(type, query || '', opts);
  const search = new Search({ id: newId(), type, query: norm.query, display: image?.name || norm.display, meta: norm.meta, options: opts });
  if (image) search.imageInfo = { name: image.name, source: 'upload', size: image.buffer.length };
  run(search, { image, env, config }).then(
    () => onFinish?.(search),
    (err) => {
      search.status = 'error';
      search.error = err.message;
      search.finished_at = new Date().toISOString();
      search.emit('done', search.toJSON());
      onFinish?.(search);
    },
  );
  return search;
}

async function loadImage(search, upload) {
  if (upload) return { buffer: upload.buffer, name: upload.name, source: 'upload', contentType: upload.contentType };
  try {
    const r = await fetchPublic(search.query, { signal: search.controller.signal, browser: true, timeout: 20000, maxBytes: 25_000_000 });
    if (r.status !== 200) return { error: `Could not download the image (HTTP ${r.status})` };
    if (!sniff(r.buffer)) return { error: 'That address did not return an image' };
    const name = decodeURIComponent(new URL(search.query).pathname.split('/').pop() || 'image');
    search.imageInfo = { name, source: 'url', url: search.query, size: r.buffer.length };
    return { buffer: r.buffer, name, source: 'url', url: search.query, contentType: r.headers.get('content-type') };
  } catch (err) {
    if (err.hidden) return { error: 'That website does not let this page read its pictures. Save the picture, then upload it here' };
    return { error: `Could not download the image: ${err.message}` };
  }
}

async function run(search, { image: upload, env, config }) {
  const { options } = search;
  const deadline = Date.now() + options.timeout * 1000;
  const hardStop = setTimeout(() => search.controller.abort(), options.timeout * 1000 + 3000);
  const image = search.type === 'image' ? await loadImage(search, upload) : null;
  search.image = image;

  const queue = [];
  const seen = new Set();
  const enqueue = (mod, q, t, from, derived = false, meta = {}) => {
    const key = `${mod.id}|${t}|${String(q).toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const st = moduleState(mod, env, config);
    if (!st.enabled) return;
    search.total++;
    if (!st.runnable) {
      queueMicrotask(() =>
        search.add({ ...buildResult(mod, { query: q, type: t, from, derived }, 'skipped', null, { error: `Needs ${st.missing.join(' and ')} in .env` }), kind: mod.kind }),
      );
      return;
    }
    queue.push({ mod, query: q, type: t, from, derived, meta });
  };

  const enqueueType = (t, q, from, derived, meta, filter = () => true) => {
    for (const mod of MODULES.filter((m) => m.types.includes(t) && filter(m))) enqueue(mod, q, t, from, derived, meta);
  };

  const userFrom = `User supplied ${TYPE_LABELS[search.type].toLowerCase()}.`;
  enqueueType(search.type, search.query, userFrom, false, search.meta);

  // Follow-up searches decided up front.
  if (search.type === 'email') {
    const { local, domain } = search.meta;
    if (options.emailLocalPart && /^[a-z0-9._-]{4,30}$/.test(local) && !ROLE_WORDS.has(local)) {
      enqueueType('username', local, `Local part of ${search.query}.`, true, {}, (m) => m.kind === 'account' && !m.types.includes('email'));
    }
    if (options.crossSearch && domain) {
      const custom = !/^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|mac|proton|protonmail|pm|aol|gmx|web|mail|yandex|zoho|fastmail|qq|163|126)\./.test(domain);
      if (custom) enqueueType('domain', domain, `Domain of ${search.query}.`, true, {}, (m) => ['rdap-domain', 'website', 'breach-catalogue'].includes(m.id));
    }
  }

  if (search.type === 'name' && options.crossSearch) {
    enqueueType('darkweb', search.query, `Keyword search for "${search.query}".`, true, {}, (m) => ['ransomware-live', 'breach-catalogue'].includes(m.id));
  }

  const deriveFrom = (task, output) => {
    const list = (Array.isArray(output) ? output : [output]).flatMap((o) => o?.derive || []);
    for (const d of list) {
      if (!d?.type || !d.value) continue;
      if (d.reason === 'domainIp' && !options.domainIp) continue;
      if (task.derived) continue; // one level of follow-ups only
      enqueueType(d.type, d.value, d.from || `Derived from ${task.query}.`, true, {});
    }
  };

  const runTask = async (task) => {
    const { mod } = task;
    const ctxBase = { query: task.query, type: task.type, from: task.from, derived: task.derived };
    await acquire(); // wait for a free slot first, so queueing does not eat into the module's own time
    const remaining = deadline - Date.now();
    const started = Date.now();
    if (remaining < 1500 || search.controller.signal.aborted) {
      search.add({ ...buildResult(mod, ctxBase, 'skipped', null, { error: search.stopped ? 'Stopped before it ran' : 'Search time limit reached' }), kind: mod.kind });
      release();
      return;
    }
    const limit = Math.min(mod.timeout || DEFAULT_MODULE_TIMEOUT, remaining);
    const signal = AbortSignal.any([search.controller.signal, AbortSignal.timeout(limit)]);
    const keysUsed = new Set();
    const watchedEnv = new Proxy(env, { get: (all, name) => (all[name] && keysUsed.add(name), all[name]) });
    try {
      const ctx = { query: task.query, type: task.type, meta: task.meta, options, env: watchedEnv, http: createHttp(signal), image };
      const output = await Promise.race([
        mod.run(ctx),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error(`Timed out after ${Math.round(limit / 1000)}s`)), { once: true })),
      ]);
      const found = output && (!Array.isArray(output) || output.length > 0);
      search.add({ ...buildResult(mod, ctxBase, found ? 'found' : 'not_found', found ? output : null, { elapsed_ms: Date.now() - started }), kind: mod.kind });
      if (found) deriveFrom(task, output);
    } catch (err) {
      const msg = search.stopped ? 'Stopped before it finished' : explain(err, keysUsed);
      search.add({ ...buildResult(mod, ctxBase, search.stopped ? 'skipped' : 'error', null, { elapsed_ms: Date.now() - started, error: msg }), kind: mod.kind });
    } finally {
      release();
    }
  };

  // Worker pool that keeps pulling until no queued or running work remains (follow-ups can be added mid-run).
  let running = 0;
  await new Promise((resolve) => {
    const pump = () => {
      while (running < PER_SEARCH_CONCURRENCY && queue.length) {
        const task = queue.shift();
        running++;
        runTask(task).finally(() => {
          running--;
          pump();
        });
      }
      if (!running && !queue.length) resolve();
    };
    pump();
  });

  // Let skipped-module microtasks flush before finishing.
  await new Promise((r) => setTimeout(r, 0));
  clearTimeout(hardStop);
  search.status = search.stopped ? 'cancelled' : 'done';
  search.finished_at = new Date().toISOString();
  search.image = image ? { ...image, buffer: undefined } : null;
  search.imageBuffer = image?.buffer;
  search.emit('done', search.toJSON());
}
