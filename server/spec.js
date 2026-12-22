// Turns a module's raw output into the standard result record.
// The record follows the publicly documented "spec format" layout used by commercial OSINT APIs
// (module / status / query / from / reliable_source / data / front_schemas / spec_format),
// so tools built for that layout can read Footprint's output, plus a few extension fields.

import { TYPES, normalizeQuery } from './detect.js';
import { decodeEntities, stripHtml } from './modules/util.js';

// Standard keys, in display order.
export const STANDARD_KEYS = [
  'name',
  'first_name',
  'last_name',
  'username',
  'email',
  'phone',
  'email_hint',
  'phone_hint',
  'location',
  'coordinates',
  'gender',
  'age',
  'language',
  'website',
  'bio',
  'followers',
  'following',
  'verified',
  'premium',
  'private',
  'breach',
  'devices',
  'creation_date',
  'last_seen',
  'id',
  'profile_url',
  'picture_url',
  'banner_url',
];

const DATE_KEYS = new Set(['creation_date', 'last_seen']);

export function properKey(key) {
  return String(key)
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

export function snakeKey(label) {
  return String(label)
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

/** Shorten very large source records: long lists keep their first 25 items, long texts 2,000 characters. */
export function trimRaw(v, depth = 0) {
  if (typeof v === 'string') return v.length > 2000 ? `${v.slice(0, 2000)}… (shortened)` : v;
  if (Array.isArray(v)) {
    const out = v.slice(0, 25).map((x) => trimRaw(x, depth + 1));
    if (v.length > 25) out.push(`… ${v.length - 25} more`);
    return out;
  }
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (depth > 8) return '…';
    return Object.fromEntries(Object.entries(v).slice(0, 200).map(([k, x]) => [k, trimRaw(x, depth + 1)]));
  }
  return typeof v === 'bigint' ? String(v) : v;
}

function isEmpty(v) {
  return (
    v === undefined ||
    v === null ||
    v === '' ||
    (typeof v === 'number' && !Number.isFinite(v)) ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)
  );
}

export function typeOf(key, v) {
  if (key === 'coordinates') return 'geo';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (Array.isArray(v)) return 'list';
  if (v && typeof v === 'object') return 'dict';
  if (DATE_KEYS.has(key) || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(v))) return 'datetime';
  return 'str';
}

function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const s = d.toISOString();
  return s.slice(11, 19) === '00:00:00' ? s.slice(0, 10) : `${s.slice(0, 10)} ${s.slice(11, 16)} UTC`;
}

// Numbers that name something rather than count it are shown without thousands separators.
const NAMING_NUMBER = /\b(id|ids|uid|code|asn|port|year|number|handle)\b/i;

export function displayValue(key, v) {
  if (isEmpty(v)) return undefined;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return NAMING_NUMBER.test(key) ? String(v) : v.toLocaleString('en-US');
  if (key === 'coordinates' && typeof v === 'object') return `${Number(v.lat).toFixed(4)}, ${Number(v.lng).toFixed(4)}`;
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  if (DATE_KEYS.has(key) || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(v))) return fmtDate(v);
  return String(v);
}

function cleanList(list) {
  return (Array.isArray(list) ? list : [list]).flat().filter((x) => x !== undefined && x !== null && x !== false && x !== '');
}

function safeUrl(u) {
  if (typeof u !== 'string') return undefined;
  const s = u.trim().startsWith('//') ? `https:${u.trim()}` : u.trim();
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : undefined;
}

// Pictures that sites show for someone who has not chosen one.
const STOCK_PICTURE = /(^|[/_.-])(defaults?|missing|no[-_]?(title|portrait|avatar|photo|image|picture)|placeholder|anonymous|blank)([/_.\d-]|$)|\/embed\/avatars\/|\/images\/camera_|\/itemshare\/logo|\/booking\/ogimage|^s\d\.dmcdn\.net\/d\/|fef49e7fa7e1997310d705b2a6158ff8dc1cdfeb|2a96cbd8b46e442fc41c2b86b821562f/i;

function ownPicture(url) {
  if (!url || !URL.canParse(url)) return undefined;
  const u = new URL(url);
  if (STOCK_PICTURE.test(u.host + u.pathname)) return undefined;
  if (!/(^|\.)(gravatar\.com|libravatar\.org)$/.test(u.hostname)) return url;
  // Ask for an error instead of a drawn stand-in when the person has no picture there.
  u.searchParams.delete('default');
  u.searchParams.set('d', '404');
  return u.href;
}

const MARKUP = /<\/?(a|abbr|b|blockquote|br|center|code|div|em|font|h[1-6]|hr|i|img|li|ol|p|pre|s|small|span|strong|sub|sup|table|td|tr|u|ul)\b[^<>]*>/i;
const ENTITY = /&(#\d+|#x[\da-f]+|amp|quot|lt|gt|apos|nbsp);/i;
const plainText = (s) => (MARKUP.test(s) ? stripHtml(s) || '' : ENTITY.test(s) ? decodeEntities(s) : s);

const NOTHING = /^(n\/a|none|null|undefined|nil|unknown|-+|\.+|\?+)$/i; // typed into a field that may not be empty

function normalizeProfile(p) {
  const out = { ...p };
  for (const k of ['name', 'location', 'website', 'bio']) if (typeof out[k] === 'string' && NOTHING.test(out[k].trim())) out[k] = undefined;
  for (const k of ['picture_url', 'banner_url', 'profile_url']) out[k] = safeUrl(out[k]);
  out.picture_url = ownPicture(out.picture_url);
  if (out.website && typeof out.website === 'string' && !/^https?:\/\//i.test(out.website) && /\./.test(out.website)) {
    out.website = `https://${out.website.trim()}`;
  }
  if (out.website) out.website = safeUrl(out.website) || undefined;
  for (const k of ['creation_date', 'last_seen']) {
    if (out[k]) {
      const d = new Date(out[k]);
      out[k] = Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1990 || d.getTime() > Date.now() + 864e5 ? undefined : d.toISOString().replace('.000Z', 'Z');
    }
  }
  if (typeof out.bio === 'string') out.bio = plainText(out.bio).trim().slice(0, 2000) || undefined;
  if (out.coordinates) {
    const lat = Number(out.coordinates.lat);
    const lng = Number(out.coordinates.lng);
    out.coordinates = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
  }
  return out;
}

/** Build the spec_format entry for one profile. */
function buildSpec(p) {
  const spec = { registered: { proper_key: 'Registered', value: true, type: 'bool' } };
  for (const key of STANDARD_KEYS) {
    const v = p[key];
    if (isEmpty(v)) continue;
    spec[key] = { proper_key: properKey(key), value: v, type: typeOf(key, v) };
  }
  spec.platform_variables = Object.entries(p.extra || {})
    .filter(([, v]) => !isEmpty(v))
    .map(([label, v]) => ({ key: snakeKey(label), proper_key: label, value: v, type: typeOf('', v) }));
  return spec;
}

/** Build the front_schemas entry (what the results card shows) for one profile. */
function buildFront(moduleName, p) {
  const extras = Object.entries(p.extra || {})
    .map(([label, v]) => [label, displayValue(label, v)])
    .filter(([, d]) => d !== undefined && d.length <= 600);
  const shown = new Set(extras.map(([, d]) => d));
  const body = {};
  const order = ['name', 'username', 'email', 'phone', 'email_hint', 'phone_hint', 'location', 'gender', 'age', 'language', 'website', 'followers', 'following', 'creation_date', 'last_seen', 'id'];
  const labels = { creation_date: 'Created', last_seen: 'Last seen', id: 'ID' };
  // These often repeat a more exact field, such as "Registered" or "Channel ID".
  const mayRepeat = new Set(['creation_date', 'last_seen', 'id', 'followers']);
  for (const key of order) {
    const v = displayValue(key, p[key]);
    if (v !== undefined && !(mayRepeat.has(key) && shown.has(v))) body[labels[key] || properKey(key)] = v;
  }
  for (const [label, d] of extras) body[label] = d;
  const tags = cleanList(p.tags).map((t) => ({ tag: String(t) }));
  for (const flag of ['verified', 'premium', 'private']) if (p[flag] === true) tags.push({ tag: properKey(flag) });
  if (p.breach === true) tags.push({ tag: 'Breach' });

  return {
    module: moduleName,
    image: p.picture_url,
    banner: p.banner_url,
    title: p.title || p.name || p.username,
    subtitle: p.subtitle,
    bio: p.bio,
    profile_url: p.profile_url,
    body,
    tags,
    chart: p.chart,
    table: p.table,
    links: cleanList(p.links)
      .map((l) => ({ label: String(l.label || l.url).slice(0, 200), url: safeUrl(l.url) }))
      .filter((l) => l.url),
    pivots: cleanList(p.pivots).filter((x) => x.type && x.value).map(cleanPivot),
    timeline: {
      registered: true,
      registered_date: p.creation_date || null,
      last_seen: Boolean(p.last_seen),
      last_seen_date: p.last_seen || null,
      events: cleanList(p.events)
        .map((e) => ({ date: e.date && !Number.isNaN(new Date(e.date).getTime()) ? new Date(e.date).toISOString() : null, title: String(e.title || ''), detail: e.detail ? String(e.detail) : undefined }))
        .filter((e) => e.date && e.title),
    },
  };
}

/** Put a value into the form its search type expects. */
function cleanPivot({ type, value, label }) {
  let v = String(value).trim();
  if (type === 'username') v = v.replace(/^@/, '').replace(/\.bsky\.social$/i, '');
  if (type === 'domain') v = v.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (type === 'email') v = v.toLowerCase();
  return { type, value: v, label };
}

/** Whether the search box would accept a value. Phone numbers may lack their country code, so they pass. */
function searchable({ type, value }) {
  if (type === 'phone' || !TYPES.includes(type)) return true;
  try {
    return Boolean(normalizeQuery(type, value));
  } catch {
    return false;
  }
}

/** Pull standard pivots (usernames, emails, domains, phones) out of a profile automatically. */
function autoPivots(p, mod) {
  const out = [];
  if (p.username && !mod.noUsernamePivot) {
    const u = String(p.username).replace(/^@/, '').split('@')[0];
    const isDomainHandle = mod.name === 'Bluesky' && !/\.bsky\.social$/i.test(u);
    out.push({ type: isDomainHandle ? 'domain' : 'username', value: u, label: `${mod.name} username` });
  }
  if (p.email && typeof p.email === 'string') for (const e of p.email.split(/,\s*/)) if (/@/.test(e)) out.push({ type: 'email', value: e.trim(), label: `${mod.name} email` });
  if (p.phone && typeof p.phone === 'string') for (const ph of p.phone.split(/,\s*/)) if (/\d{6,}/.test(ph.replace(/\D/g, ''))) out.push({ type: 'phone', value: ph.trim(), label: `${mod.name} phone` });
  if (p.website) {
    try {
      const host = new URL(p.website).hostname.replace(/^www\./, '');
      if (host && !/(^|\.)(linktr\.ee|bit\.ly|t\.co|youtube\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|github\.com|tiktok\.com|linkedin\.com)$/.test(host)) {
        out.push({ type: 'domain', value: host, label: `${mod.name} website` });
      }
    } catch {
      /* ignore */
    }
  }
  return out.map(cleanPivot);
}

/**
 * Build a result record for a module run.
 * @param {object} mod  module definition
 * @param {object} ctx  { query, type, from, derived }
 * @param {'found'|'not_found'|'error'|'skipped'} status
 * @param {object|object[]|null} output module output
 */
export function buildResult(mod, ctx, status, output, extra = {}) {
  const base = {
    module: mod.id,
    name: mod.name,
    category: mod.category,
    status,
    query: ctx.query,
    type: ctx.type,
    from: ctx.from,
    derived: Boolean(ctx.derived),
    reliable_source: mod.reliable !== false,
    elapsed_ms: extra.elapsed_ms ?? null,
    error: extra.error ?? null,
    data: null,
    front_schemas: [],
    spec_format: [],
  };
  if (status !== 'found' || !output) return base;

  const profiles = (Array.isArray(output) ? output : [output]).filter(Boolean).map(normalizeProfile);
  const raws = profiles.map((p) => (p.raw === undefined ? null : trimRaw(p.raw)));
  base.data = raws.length === 1 ? raws[0] : raws;
  base.spec_format = profiles.map((p) => buildSpec(p));
  base.front_schemas = profiles.map((p) => {
    const front = buildFront(mod.name, p);
    // Offer each value once, and never the thing that was just searched.
    const seen = new Set([`${ctx.type}:${String(ctx.query).toLowerCase()}`]);
    front.pivots = [...front.pivots, ...autoPivots(p, mod)].filter((pv) => {
      const k = `${pv.type}:${pv.value.toLowerCase()}`;
      if (!pv.value || seen.has(k) || !searchable(pv)) return false;
      seen.add(k);
      return true;
    });
    return front;
  });
  return base;
}

/** What the history shows about a finished search. */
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
