// Outbound HTTP helpers shared by every lookup module.
// - per-request timeouts tied to the search's abort signal
// - a small in-memory cache for repeat lookups
// - per-host pacing for sources with strict rate limits
// - SSRF protection for URLs that come from the user (images, websites)
import { Buffer } from 'node:buffer';
import net from 'node:net';
import { lookup } from './dns.js';
import { IN_PAGE } from './platform.js';

export const UA_API = 'Footprint/1.0 (self-hosted OSINT tool)';
export const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- cache
const cache = new Map();
const CACHE_MAX = 800;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function cacheSet(key, value, ttlMs) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + ttlMs });
}

export function clearCache() {
  const n = cache.size;
  cache.clear();
  return n;
}

// ---------------------------------------------------------------- pacing
// Minimum gap between requests to the same host (ms). Sources not listed are not paced.
const HOST_GAP = {
  'nominatim.openstreetmap.org': 1100,
  'api.jikan.moe': 400,
  'www.reddit.com': 800,
  'api.coingecko.com': 1500,
  'crt.sh': 500,
  'api.github.com': 150,
  'api.ethplorer.io': 550,
};
const nextSlot = new Map();

async function pace(host) {
  const gap = HOST_GAP[host];
  if (!gap) return;
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(host) || 0);
  nextSlot.set(host, at + gap);
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

// ---------------------------------------------------------------- core request
async function readLimited(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let room = maxBytes;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value.subarray(0, room));
    room -= value.length;
    if (room <= 0) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks);
}

/**
 * Perform one HTTP request.
 * @returns {Promise<{status:number, ok:boolean, url:string, headers:Headers, text:string, buffer:Buffer, json:()=>any}>}
 */
export async function request(url, opts = {}) {
  const started = Date.now();
  // Gateways often fail once, or cut the connection, and then answer. So ask a second time if there is still time.
  const mayRetry = () => (opts.method || 'GET') === 'GET' && !opts.noRetry && !opts.signal?.aborted && Date.now() - started < 6000;
  try {
    const r = await once(url, opts);
    if (![500, 502, 503, 504].includes(r.status) || !mayRetry()) return r;
  } catch (err) {
    if (err.message !== CUT || !mayRetry()) throw err;
  }
  await new Promise((resolve) => setTimeout(resolve, 700));
  return once(url, opts);
}

const SLOW = 'The source did not answer in time';
const CUT = 'The source closed the connection';
const LOST = 'The address of the source could not be found. Is this computer online?';
const CONNECTION = {
  UND_ERR_CONNECT_TIMEOUT: SLOW,
  UND_ERR_HEADERS_TIMEOUT: SLOW,
  UND_ERR_BODY_TIMEOUT: SLOW,
  ETIMEDOUT: SLOW,
  ECONNRESET: CUT,
  UND_ERR_SOCKET: CUT,
  ECONNREFUSED: 'The source refused the connection',
  ENOTFOUND: LOST,
  EAI_AGAIN: LOST,
};

async function once(url, opts) {
  const {
    method = 'GET',
    headers = {},
    body,
    browser = false,
    timeout = 15000,
    signal,
    redirect = 'follow',
    referrerPolicy,
    cacheTtl = 0,
    shared = false, // a list that is the same for every search
    maxBytes = 6_000_000,
  } = opts;

  const cacheKey = method === 'GET' && cacheTtl ? `${url}|${browser}|${JSON.stringify(headers)}` : null;
  if (cacheKey) {
    const hit = cacheGet(cacheKey);
    if (hit) return hit;
  }

  const u = new URL(url);
  await pace(u.host);

  const isJsonBody = body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Uint8Array) && !(body instanceof URLSearchParams);
  const signals = [AbortSignal.timeout(timeout)];
  if (signal) signals.push(signal);

  let res;
  try {
    res = await fetch(url, {
      method,
      redirect,
      referrerPolicy,
      // Some sources let browsers keep an answer for years. Ask again, unless it is a long list.
      ...(IN_PAGE && !shared ? { cache: 'no-store' } : {}),
      body: isJsonBody ? JSON.stringify(body) : body,
      headers: {
        // A web page cannot choose this name; the browser sends its own.
        ...(IN_PAGE ? {} : { 'user-agent': browser ? UA_BROWSER : UA_API }),
        'accept-language': 'en-US,en;q=0.9',
        ...(browser ? { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } : {}),
        ...(isJsonBody ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      signal: AbortSignal.any(signals),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new Error(`Timed out after ${Math.round(timeout / 1000)}s`);
    if (err?.name === 'AbortError') throw new Error('Cancelled');
    // Browsers do not tell a page why: the source is down, refuses pages, or has no such entry and says so in a way that pages may not read.
    if (IN_PAGE) throw Object.assign(new Error('The source sent no answer that this page may read'), { hidden: true });
    const cause = err?.cause?.code || err?.cause?.message || err?.message;
    throw new Error(CONNECTION[cause] || `Could not connect to the source (${cause})`);
  }

  const buffer = await readLimited(res, maxBytes);
  const text = buffer.toString('utf8');
  const out = {
    status: res.status,
    ok: res.ok,
    url: res.url || url,
    headers: res.headers,
    text,
    buffer,
    json() {
      return JSON.parse(text);
    },
  };
  if (cacheKey && res.ok) cacheSet(cacheKey, out, cacheTtl);
  return out;
}

/** True if the source refused because there were too many lookups. Some say so with the status that others use for "not found". */
const limited = ({ status, headers, text = '' }) =>
  status === 429 || (status === 403 && headers.get('x-ratelimit-remaining') === '0') || (status >= 400 && !/^\s*</.test(text) && /rate.?limit|too many requests/i.test(text.slice(0, 1000)));

export function describeStatus(r) {
  const { status } = r;
  if (status === 202) return 'The site asked for a human check (HTTP 202)';
  if (limited(r)) return `Too many lookups for this source. Try again later (HTTP ${status})`;
  if (status === 401) return 'The source asks for a sign-in (HTTP 401)';
  if (status === 403) return 'Blocked by the source (HTTP 403)';
  if (status === 451) return 'The source may not show this for legal reasons (HTTP 451)';
  if (status >= 500) return `Source unavailable (HTTP ${status})`;
  return `Unexpected response (HTTP ${status})`;
}

// Pages that ask the visitor to prove they are human. Footprint does not try to get past them.
const HUMAN_CHECK = /<title[^>]*>\s*(?:just a moment\.\.\.|client challenge|making sure you(?:&#39;|')re not a bot|attention required! \| cloudflare|[^<]*verify you are (?:a )?human)/i;

/** An empty page or a human check says nothing about the search, so both count as failures. */
export function assertAnswer(r) {
  if (!r.text.trim()) throw new Error('The source sent an empty answer');
  if (HUMAN_CHECK.test(r.text.slice(0, 50_000))) throw new Error('The site asked for a human check, so this could not be looked up');
}

const isObject = (v) => v !== null && typeof v === 'object';

/** What the source itself wrote about a problem, or nothing. */
function complaint(answer) {
  if (!isObject(answer)) return undefined;
  const { error, errors, Errors, message, comment } = answer;
  const words = [error, errors?.[0], Errors?.[0], message, comment].flatMap((v) => (isObject(v) ? [v.message, v.info, v.description, v.detail] : [v]));
  return words.find((v) => typeof v === 'string' && v.trim())?.trim().slice(0, 140);
}

/** True if the answer has this field ("data.user"), or is a list (Array). An empty value counts as well. */
const has = (answer, needs) => (needs === Array ? Array.isArray(answer) : needs.split('.').reduce((v, key) => (isObject(v) ? v[key] : undefined), answer) !== undefined);

/**
 * Build the per-module HTTP client handed to lookup modules.
 * json()/text() return null for "not found" statuses (404 by default) and throw for other failures.
 *
 * Two options of json() keep a problem at the source from looking like "nothing found":
 *   needs  the field that every real answer has. Some sources report a problem as a normal answer without it.
 *   says   how the source words "not found", for sources that use the same status for other problems too.
 */
export function createHttp(signal) {
  async function json(url, opts = {}) {
    const { notFound = [404], needs, says, ...rest } = opts;
    const r = await request(url, { signal, ...rest, headers: { accept: 'application/json', ...(rest.headers || {}) } });
    if (r.status === 204 || (notFound.includes(r.status) && !limited(r) && (!says || says.test(r.text)))) return null;
    if (!r.ok) throw new HttpError(r.status, describeStatus(r));
    assertAnswer(r);
    const t = r.text.trim();
    if (t === 'null') return null;
    let answer;
    try {
      answer = JSON.parse(t);
    } catch {
      throw new Error('The source returned something that is not JSON');
    }
    if (needs && !has(answer, needs)) {
      const words = complaint(answer);
      throw new Error(words ? `The source reported a problem: ${words}` : 'The source sent an answer that Footprint cannot read');
    }
    return answer;
  }

  /**
   * For search addresses. They exist whether or not anything matches, so "404" means that the
   * lookup failed, not that there is nothing to find.
   */
  async function search(url, opts = {}) {
    const answer = await json(url, { ...opts, notFound: [] });
    if (answer === null) throw new Error('The source sent an empty answer');
    return answer;
  }

  async function text(url, opts = {}) {
    const { notFound = [404, 410], ...rest } = opts;
    const r = await request(url, { signal, ...rest });
    if (notFound.includes(r.status) && !limited(r)) return null;
    if (!r.ok) throw new HttpError(r.status, describeStatus(r));
    assertAnswer(r);
    return r;
  }

  async function raw(url, opts = {}) {
    return request(url, { signal, ...opts });
  }

  return { json, search, text, raw, signal };
}

// ---------------------------------------------------------------- SSRF guard
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return l === '::' || l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb') || l.startsWith('ff');
  }
  return true;
}

export async function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('Not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs are allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Refusing to fetch a local address');
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host).catch(() => []);
  if (!addrs.length) throw new Error(`No address is known for ${host}`);
  for (const a of addrs) if (isPrivateIp(a.address)) throw new Error('Refusing to fetch a private or local network address');
  return u;
}

/** Fetch a user-supplied URL, re-checking every redirect hop against the SSRF guard. */
export async function fetchPublic(url, opts = {}) {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    await assertPublicUrl(current);
    // Browsers follow redirects themselves, and do not tell a page about them.
    if (IN_PAGE) return Object.assign(await request(current, opts), { redirects: 0 });
    const r = await request(current, { ...opts, redirect: 'manual' });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      current = new URL(r.headers.get('location'), current).toString();
      continue;
    }
    r.url = current;
    r.redirects = hop;
    return r;
  }
  throw new Error('Too many redirects');
}
