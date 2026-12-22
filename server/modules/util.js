// Small helpers shared by the lookup modules.
import { createHash } from 'node:crypto';

export const enc = encodeURIComponent;

// A username that should not exist anywhere; used by the self-test for negative checks.
export const NEG_USERNAME = 'qzxv8k2m9wplt';

/** Load something once and keep it for a while; concurrent callers share the same request. */
export function keep(ttl, load) {
  let at = 0;
  let value = null;
  return (http) => {
    if (value && Date.now() - at < ttl) return value;
    at = Date.now();
    value = load(http).catch((err) => {
      value = null;
      throw err;
    });
    return value;
  };
}

export const md5 = (s) => createHash('md5').update(s).digest('hex');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Convert unix seconds / milliseconds / date strings to ISO 8601, or undefined. */
export function iso(v) {
  if (v === undefined || v === null || v === '' || v === 0 || v === '0') return undefined;
  let d;
  if (typeof v === 'number') d = new Date(v < 1e12 ? v * 1000 : v);
  else if (/^\d{9,13}$/.test(String(v).trim())) {
    const n = Number(v);
    d = new Date(n < 1e12 ? n * 1000 : n);
  } else d = new Date(String(v).trim());
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString().replace('.000Z', 'Z');
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', middot: '·', bull: '•', copy: '©', reg: '®' };

export function decodeEntities(s) {
  if (s === undefined || s === null) return s;
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function stripHtml(html) {
  if (html === undefined || html === null) return undefined;
  const t = decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return t || undefined;
}

/** Read a <meta property|name|itemprop="..." content="..."> value. */
export function metaContent(html, name) {
  if (!html) return undefined;
  const esc = name.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&');
  const tags = html.match(new RegExp(`<meta\\b[^>]*\\b(?:property|name|itemprop)\\s*=\\s*["']${esc}["'][^>]*>`, 'i'));
  if (!tags) return undefined;
  const m = tags[0].match(/\bcontent\s*=\s*"([^"]*)"/i) || tags[0].match(/\bcontent\s*=\s*'([^']*)'/i);
  const v = m ? decodeEntities(m[1]).trim() : '';
  return v || undefined;
}

export function htmlTitle(html) {
  const m = html?.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() || undefined : undefined;
}

export function nextData(html) {
  const m = html?.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]);
  } catch {
    return undefined;
  }
}

/** "1.2K", "3 456 subscribers", "12,345" -> number */
export function parseCount(s) {
  if (s === undefined || s === null) return undefined;
  if (typeof s === 'number') return s;
  const m = String(s).replace(/ /g, ' ').match(/([\d][\d\s.,]*)\s*([KMB])?/i);
  if (!m) return undefined;
  let numStr = m[1].trim();
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  if (mult > 1) numStr = numStr.replace(',', '.').replace(/\s/g, '');
  else numStr = numStr.replace(/[\s.,]/g, '');
  const n = Number(numStr) * mult;
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

export const num = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)));

export const unique = (arr) => [...new Set(arr.filter(Boolean))];

/** "gb" -> "United Kingdom"; anything that is not a two-letter code stays as it is. */
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
export function country(code) {
  if (!/^[A-Za-z]{2}$/.test(code || '')) return code || undefined;
  try {
    const n = regions.of(code.toUpperCase());
    return n && n !== code.toUpperCase() ? n : undefined;
  } catch {
    return undefined;
  }
}

/** For a page that shows neither what was looked for nor the site's own "no such page". */
export const unreadable = () => new Error('The site sent a page that Footprint cannot read');

// Second-level labels that act like a top-level domain under a country code (example.co.uk).
const SECOND_LEVEL = new Set('ac co com edu gob go gouv gov ltd me mil ne net nhs nom or org plc sch'.split(' '));

/** "news.example.co.uk" -> "example.co.uk". Undefined for a bare suffix such as "co.uk". */
export function registrable(host) {
  const p = String(host || '').toLowerCase().split('.').filter(Boolean);
  if (p.length < 2 || !/^([a-z]{2,}|xn--[a-z0-9-]+)$/.test(p[p.length - 1])) return undefined; // not a domain name
  const suffix = p[p.length - 1].length === 2 && SECOND_LEVEL.has(p[p.length - 2]) ? 2 : 1;
  return p.length > suffix ? p.slice(-(suffix + 1)).join('.') : undefined;
}

// Names that hosting companies give their machines. They say nothing about who uses the address.
const HOSTING = /(^|\.)(googleusercontent\.com|1e100\.net|amazonaws\.com|cloudfront\.net|akamai(technologies|edge)\.(com|net)|akamaiedge\.net|azure\.com|cloudapp\.net|windows\.net|linodeusercontent\.com|vultrusercontent\.com|digitalocean\.com|contaboserver\.net|your-server\.de|ovh\.(net|ca|us)|fastly\.net)$/i;

/** Domains worth searching next, from a list of host names. */
export const domainsOf = (hosts) => unique((hosts || []).filter((h) => !HOSTING.test(h)).map(registrable));

// Map well-known profile URLs to (platform, username) for pivots.
const SOCIAL_PATTERNS = [
  [/^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/@?([A-Za-z0-9_]{1,15})\/?(?:[?#].*)?$/i, 'X/Twitter'],
  [/^https?:\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9_.]{1,30})\/?(?:[?#].*)?$/i, 'Instagram'],
  [/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/?(?:[?#].*)?$/i, 'GitHub'],
  [/^https?:\/\/(?:www\.)?tiktok\.com\/@([A-Za-z0-9_.]{1,30})\/?(?:[?#].*)?$/i, 'TikTok'],
  [/^https?:\/\/(?:www\.)?youtube\.com\/@([A-Za-z0-9_.-]{1,40})\/?(?:[?#].*)?$/i, 'YouTube'],
  [/^https?:\/\/(?:www\.)?twitch\.tv\/([A-Za-z0-9_]{3,25})\/?(?:[?#].*)?$/i, 'Twitch'],
  [/^https?:\/\/(?:www\.)?reddit\.com\/u(?:ser)?\/([A-Za-z0-9_-]{3,20})\/?(?:[?#].*)?$/i, 'Reddit'],
  [/^https?:\/\/(?:www\.)?linkedin\.com\/in\/([A-Za-z0-9_-]{3,100})\/?(?:[?#].*)?$/i, 'LinkedIn'],
  [/^https?:\/\/(?:www\.)?t\.me\/([A-Za-z0-9_]{5,32})\/?(?:[?#].*)?$/i, 'Telegram'],
  [/^https?:\/\/(?:www\.)?facebook\.com\/([A-Za-z0-9.]{5,50})\/?(?:[?#].*)?$/i, 'Facebook'],
  [/^https?:\/\/bsky\.app\/profile\/([A-Za-z0-9.-]{3,253})\/?(?:[?#].*)?$/i, 'Bluesky'],
  [/^https?:\/\/(?:www\.)?soundcloud\.com\/([A-Za-z0-9_-]{2,40})\/?(?:[?#].*)?$/i, 'SoundCloud'],
];
const NOT_USERNAMES = new Set(
  (
    'share sharer intent home login signup join explore hashtag search watch channel p reel reels stories pages groups events about privacy terms tos legal ' +
    'features marketplace trending topics collections sponsors pricing security enterprise customer-stories readme settings notifications orgs organizations ' +
    'apps issues pulls new contact blog support docs help team solutions resources partners why-github mobile education site codespaces stars discover status ' +
    'jobs careers company policies profile.php dialog plugins public i premium-support open-source accelerator newsroom press downloads directory legal'
  ).split(' '),
);

export function socialPivot(url) {
  if (typeof url !== 'string') return null;
  for (const [re, platform] of SOCIAL_PATTERNS) {
    const m = url.trim().match(re);
    if (!m || NOT_USERNAMES.has(m[1].toLowerCase())) continue;
    // A Bluesky handle can be a domain name the person controls.
    if (platform === 'Bluesky' && !/\.bsky\.social$/i.test(m[1])) return { type: 'domain', value: m[1].toLowerCase(), label: 'Bluesky handle' };
    return { type: 'username', value: m[1].replace(/\.bsky\.social$/i, ''), label: platform };
  }
  return null;
}

export function linksToPivots(links) {
  return (links || []).map((l) => socialPivot(l.url)).filter(Boolean);
}

// Addresses that only show how to fill in a form, or that belong to error-tracking code.
const NOT_REAL_MAIL = /^(example|email|name|user|username|you|your|yourname|your\.name|your-?email|someone)@|@(example\.(com|org|net)|domain\.(com|tld)|email\.com|(your|my)-?(domain|company|site|website)\.\w+|company\.com|site\.com|website\.com)$|@(\w+\.)*(sentry\.io|sentry-next\.wixpress\.com|wixpress\.com)$|\.ingest\./;

/** Emails that appear in a blob of text/HTML. */
export function findEmails(text) {
  return unique(
    (String(text || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) || [])
      .map((e) => e.toLowerCase())
      .filter((e) => !/\.(png|jpe?g|gif|svg|webp|css|js)$/.test(e) && !NOT_REAL_MAIL.test(e)),
  );
}
