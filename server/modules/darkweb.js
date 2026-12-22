// Dark-web and breach intelligence from public threat-intelligence sources.
// These index what criminal sites publish (ransomware leak-site claims, known breaches);
// Footprint never connects to the dark web itself and never links to leak sites.
import { enc, iso, stripHtml, unique } from './util.js';

let breachCache = { at: 0, list: null };
async function breachCatalogue(http) {
  if (breachCache.list && Date.now() - breachCache.at < 6 * 3600e3) return breachCache.list;
  const list = await http.json('https://haveibeenpwned.com/api/v3/breaches', { timeout: 20000, maxBytes: 20_000_000 });
  if (!Array.isArray(list)) throw new Error('Could not load the list of breaches');
  breachCache = { at: Date.now(), list };
  return breachCache.list;
}

function breachProfile(b) {
  return {
    id: b.Name,
    name: b.Title,
    website: b.Domain ? `https://${b.Domain}` : undefined,
    bio: stripHtml(b.Description)?.slice(0, 600),
    picture_url: b.LogoPath,
    profile_url: `https://haveibeenpwned.com/Breach/${enc(b.Name)}`,
    breach: true,
    extra: {
      'Breach date': b.BreachDate,
      'Added to HIBP': b.AddedDate?.slice(0, 10),
      Accounts: b.PwnCount,
      'Exposed data': (b.DataClasses || []).join(', '),
      Verified: b.IsVerified,
      Sensitive: b.IsSensitive || undefined,
      'Spam list': b.IsSpamList || undefined,
    },
    tags: [b.IsVerified ? 'Verified breach' : 'Unverified', b.IsSensitive && 'Sensitive', b.IsSpamList && 'Spam list'],
    events: [{ date: b.BreachDate, title: `Breach: ${b.Title}`, detail: `${(b.PwnCount || 0).toLocaleString('en-US')} accounts` }],
    raw: { ...b, Description: stripHtml(b.Description) },
  };
}

/** Drop Markdown marks and pictures from a post. */
const plainText = (s) =>
  s
    ? stripHtml(String(s).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'))
        ?.replace(/^\s*#{1,6}\s*|\*\*|__|^\s*[-=]{3,}\s*$/gm, '')
        .replace(/\s+/g, ' ')
        .trim()
    : undefined;

export default [
  {
    id: 'ransomware-live',
    name: 'Ransomware leak claims',
    category: 'Threat intelligence',
    kind: 'analysis',
    types: ['darkweb', 'domain'],
    timeout: 25000,
    test: { positive: 'hospital' },
    async run({ query, type, http }) {
      const kw = type === 'domain' ? query.replace(/^www\./, '') : query;
      if (kw.length < 3) return null;
      const rows = await http.json(`https://api.ransomware.live/v2/searchvictims/${enc(kw)}`, { needs: Array, timeout: 23000, maxBytes: 15_000_000, notFound: [404] });
      let list = Array.isArray(rows) ? rows : [];
      if (type === 'domain') {
        const label = kw.split('.')[0];
        list = list.filter((v) => String(v.website || v.domain || '').toLowerCase().includes(kw) || String(v.post_title || v.victim || '').toLowerCase().includes(label));
      }
      if (!list.length) return null;
      // The search also matches the text of a post, so show where the keyword was found and put name matches first.
      const has = (s) => String(s || '').toLowerCase().includes(kw.toLowerCase());
      const matchedIn = (v) => (has(v.post_title || v.victim || v.name) ? 'Victim name' : has(v.website || v.domain) ? 'Victim website' : has(v.description) ? 'Text of the post only' : 'Other details of the post');
      const rank = (v) => (/^Victim/.test(matchedIn(v)) ? 0 : 1);
      list.sort((a, b) => rank(a) - rank(b) || String(b.attackdate || b.discovered || '').localeCompare(String(a.attackdate || a.discovered || '')));
      return list.slice(0, 15).map((v) => {
        const date = v.attackdate || v.discovered || v.published;
        const victim = v.post_title || v.victim || v.name;
        return {
          name: victim,
          website: v.website && !/\.onion/i.test(v.website) ? v.website : undefined,
          location: v.country,
          bio: plainText(v.description)?.slice(0, 300),
          extra: { 'Keyword found in': matchedIn(v), Group: v.group || v.group_name, Sector: v.activity, Country: v.country, 'Claimed on': iso(date)?.slice(0, 10), 'Discovered': iso(v.discovered)?.slice(0, 10), 'Data size': v.data_size || undefined, Note: 'This is the attackers\' own claim. It has not been confirmed.' },
          tags: [rank(v) ? 'Mention only' : 'Name match', v.group || v.group_name, v.activity],
          events: [date && { date, title: `Ransomware claim: ${victim}`, detail: `by ${v.group || v.group_name}` }],
          raw: { victim, group: v.group || v.group_name, date, country: v.country, sector: v.activity, website: v.website },
        };
      });
    },
  },
  {
    id: 'breach-catalogue',
    name: 'Known data breaches',
    category: 'Breaches',
    kind: 'analysis',
    types: ['darkweb', 'domain'],
    test: { positive: 'adobe' },
    async run({ query, type, http }) {
      const q = query.toLowerCase().replace(/^www\./, '');
      const list = await breachCatalogue(http);
      const hits = list.filter((b) => {
        const domain = String(b.Domain || '').toLowerCase();
        if (type === 'domain') return domain === q || domain.endsWith(`.${q}`);
        return domain.includes(q) || String(b.Name || '').toLowerCase().includes(q) || String(b.Title || '').toLowerCase().includes(q);
      });
      if (!hits.length) return null;
      return hits.sort((a, b) => String(b.BreachDate).localeCompare(String(a.BreachDate))).slice(0, 15).map(breachProfile);
    },
  },
  {
    id: 'darkweb-manual',
    name: 'Dark-web search engines',
    category: 'Manual checks',
    kind: 'links',
    types: ['darkweb', 'username', 'email', 'domain'],
    async run({ query }) {
      const e = encodeURIComponent(query);
      return {
        title: 'Search these yourself',
        subtitle: 'These engines block automated searches, so Footprint links to them instead.',
        links: unique([
          `https://ahmia.fi/search/?q=${e}`,
          `https://intelx.io/?s=${e}`,
          `https://www.ransomware.live/`,
        ]).map((url) => ({ label: url.includes('ahmia') ? 'Ahmia (Tor search engine, clearnet)' : url.includes('intelx') ? 'Intelligence X (free account needed)' : 'ransomware.live', url })),
      };
    },
  },
];
