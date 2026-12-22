// Query type detection and normalisation.
import net from 'node:net';
import { domainToASCII } from 'node:url';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export const TYPES = ['email', 'phone', 'username', 'name', 'image', 'domain', 'ip', 'wallet', 'darkweb'];

export const TYPE_LABELS = {
  email: 'Email',
  phone: 'Phone',
  username: 'Username',
  name: 'Name',
  image: 'Image',
  domain: 'Domain',
  ip: 'IP',
  wallet: 'Wallet',
  darkweb: 'Dark web',
};

// Common TLDs: used only to tell "john.doe" (username) from "john.io" (domain).
const TLDS = new Set(
  (
    'com net org io co ai dev app me info biz xyz us uk de fr nl be es it pt ch at se no dk fi pl cz sk hu ro bg gr ru ua by kz tr il ae sa in pk bd ' +
    'cn jp kr tw hk sg my id th vn ph au nz ca mx br ar cl pe ve za ng ke eg ma tn edu gov mil int eu asia tv cc ws fm gg je im is ie lt lv ee si ' +
    'hr rs ba mk al md ge am az ir iq lb jo kw qa bh om np lk kh mn uz gl fo ad mc li lu mt cy online site store tech cloud page blog shop news ' +
    'live space website world email link club agency digital media network solutions systems studio design art social one top wiki pro name mobi ' +
    'travel today life tools zone group global eth onion sh gg ly to la so gs ac re ninja rocks host fun ink lol'
  ).split(/\s+/),
);

const WALLET_PATTERNS = [
  { chain: 'evm', label: 'EVM (Ethereum and compatible chains)', re: /^0x[a-fA-F0-9]{40}$/ },
  { chain: 'btc', label: 'Bitcoin', re: /^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/ },
  { chain: 'ltc', label: 'Litecoin', re: /^(ltc1[ac-hj-np-z02-9]{11,71}|[LM][a-km-zA-HJ-NP-Z1-9]{26,33})$/ },
  { chain: 'doge', label: 'Dogecoin', re: /^D[5-9A-HJ-NP-U][1-9A-HJ-NP-Za-km-z]{32}$/ },
  { chain: 'tron', label: 'TRON', re: /^T[1-9A-HJ-NP-Za-km-z]{33}$/ },
  { chain: 'ens', label: 'ENS name', re: /^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i },
  { chain: 'sol', label: 'Solana', re: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ },
];

export function walletChain(q) {
  const s = String(q || '').trim();
  for (const p of WALLET_PATTERNS) if (p.re.test(s)) return p;
  return null;
}

function stripUrl(q) {
  return q
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
}

export function isDomain(q) {
  const s = stripUrl(String(q || '').trim().toLowerCase());
  if (!/^(?!-)[a-z0-9¡-￿-]{1,63}(\.(?!-)[a-z0-9¡-￿-]{1,63})+$/i.test(s)) return false;
  const tld = s.split('.').pop();
  return TLDS.has(tld) || tld.startsWith('xn--') || (tld.length >= 2 && tld.length <= 3 && /^[a-z]+$/.test(tld) && s.split('.').length > 2);
}

/** Guess the type of a free-text query. Returns null when unsure. */
export function detectType(raw) {
  const q = String(raw || '').trim();
  if (!q) return null;
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(q)) return 'email';
  if (net.isIP(q)) return 'ip';
  if (/^0x[a-fA-F0-9]{40}$/.test(q) || /\.eth$/i.test(q)) return 'wallet';
  if (/^(bc1|ltc1)[a-z0-9]{11,71}$/.test(q) || /^[13LMDT][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(q)) {
    if (walletChain(q)) return 'wallet';
  }
  if (/^https?:\/\/\S+\.(jpe?g|png|gif|webp|heic|tiff?|bmp|avif)(\?\S*)?$/i.test(q)) return 'image';
  if (/^https?:\/\//i.test(q)) return 'domain';
  if (/^\+?[\d\s().-]{7,22}$/.test(q) && q.replace(/\D/g, '').length >= 7 && q.replace(/\D/g, '').length <= 15) return 'phone';
  if (isDomain(q)) return 'domain';
  if (/^@?[\w.-]{2,40}$/.test(q)) return 'username';
  if (/^[\p{L}\p{M}'’.-]+(\s+[\p{L}\p{M}'’.-]+){1,5}$/u.test(q)) return 'name';
  return null;
}

/**
 * Validate and normalise a query for a type.
 * @returns {{query:string, display:string, meta:object}}
 */
export function normalizeQuery(type, raw, options = {}) {
  const q = String(raw ?? '').trim();
  if (!TYPES.includes(type)) throw new Error(`Unknown search type "${type}"`);
  if (type !== 'image' && !q) throw new Error('Enter something to search for');
  if (q.length > 300) throw new Error('That query is too long');

  switch (type) {
    case 'email': {
      const v = q.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) throw new Error('That does not look like an email address');
      const [local, domain] = [v.slice(0, v.lastIndexOf('@')), v.slice(v.lastIndexOf('@') + 1)];
      return { query: v, display: v, meta: { local, domain } };
    }
    case 'phone': {
      const region = (options.defaultCountry || 'US').toUpperCase();
      const p = parsePhoneNumberFromString(q, q.startsWith('+') ? undefined : region);
      if (!p || !p.isPossible()) {
        throw new Error('That does not look like a phone number. Use international format, for example +44 20 7946 0000');
      }
      return { query: p.number, display: p.formatInternational(), meta: { country: p.country, valid: p.isValid() } };
    }
    case 'username': {
      const v = q.replace(/^@/, '');
      if (/\s/.test(v)) throw new Error('Usernames cannot contain spaces. Did you mean a name search?');
      if (v.length < 2) throw new Error('That username is too short');
      return { query: v, display: v, meta: {} };
    }
    case 'name': {
      const v = q.replace(/\s+/g, ' ');
      if (v.length < 3) throw new Error('That name is too short');
      const parts = v.split(' ');
      return { query: v, display: v, meta: { first: parts[0], last: parts.length > 1 ? parts[parts.length - 1] : '' } };
    }
    case 'domain': {
      const host = stripUrl(q.toLowerCase()).replace(/^www\./, '');
      const ascii = domainToASCII(host);
      if (!ascii || !/^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.([a-z]{2,}|xn--[a-z0-9-]+)$/.test(ascii)) throw new Error('That does not look like a domain name');
      return { query: ascii, display: host, meta: {} };
    }
    case 'ip': {
      if (!net.isIP(q)) throw new Error('That is not a valid IPv4 or IPv6 address');
      return { query: q.toLowerCase(), display: q, meta: { version: net.isIP(q) } };
    }
    case 'wallet': {
      const w = walletChain(q);
      if (!w) throw new Error('That does not look like a wallet address (0x…, Bitcoin, Litecoin, Dogecoin, TRON, Solana) or an ENS name');
      const v = w.chain === 'evm' || w.chain === 'ens' ? q.toLowerCase() : q;
      return { query: v, display: q, meta: { chain: w.chain, chainLabel: w.label } };
    }
    case 'image': {
      if (q && !/^https?:\/\//i.test(q)) throw new Error('Give an image URL starting with http(s)://, or upload a file');
      return { query: q, display: q || 'Uploaded image', meta: {} };
    }
    case 'darkweb': {
      if (q.length < 3) throw new Error('Use at least 3 characters');
      return { query: q, display: q, meta: {} };
    }
    default:
      return { query: q, display: q, meta: {} };
  }
}
