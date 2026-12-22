// Turns the results of a search into what the summary, timeline, map and board show.
// There is no page code in here, so it can be checked on its own.

const squash = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
export const keyOf = (type, v) => (type === 'phone' ? squash(v).replace(/[^\d+]/g, '') : squash(v).toLowerCase());

const COINS = ['evm-wallet', 'bitcoin', 'blockcypher', 'tron', 'solana'];
/**
 * What to read first, per kind of search: [label, source ids, field names, text when nothing was found, text when something was].
 * The fourth item marks a check. A check that failed is reported as failed, never as clear.
 */
const FACTS = {
  email: [
    ['Known breaches', ['hibp', 'xposedornot'], ['Breaches'], 'None found'],
    ['Devices with password-stealing malware', ['infostealer-check'], ['Infected devices'], 'None found'],
    ['Reputation', ['emailrep'], ['Reputation']],
    ['Kind of address', ['email-check'], ['Address type']],
    ['Mail service', ['email-check'], ['Mail host']],
    ['Can receive mail', ['email-check'], ['Accepts mail (MX)']],
    ['Its domain was registered', ['rdap-domain'], ['Registered']],
  ],
  phone: [
    ['Valid number', ['phone-number'], ['Valid']],
    ['Line type', ['twilio-lookup', 'numverify', 'phone-number'], ['Line type']],
    ['Country', ['phone-number'], ['Country']],
    ['Number range from', ['phone-area'], ['Number area']],
    ['Carrier', ['twilio-lookup', 'numverify'], ['Carrier']],
    ['Original carrier', ['phone-area'], ['Original carrier']],
    ['Local time at search', ['phone-area'], ['Local time at search']],
    ['Complaints to the FCC (US)', ['fcc-complaints'], ['Complaints'], 'None found'],
  ],
  name: [['US sanctions list', ['ofac-name'], [], 'No match', 'Possible match, see results']],
  domain: [
    ['Registered', ['rdap-domain'], ['Registered']],
    ['Expires', ['rdap-domain'], ['Expires']],
    ['Registrar', ['rdap-domain'], ['Registrar']],
    ['Page title', ['website'], ['Title']],
    ['Built with', ['website'], ['Technologies', 'Server']],
    ['IP address', ['dns-records'], ['A', 'AAAA']],
    ['Hosted by', ['ip-geolocation', 'ip-rdap'], ['Organization', 'ISP', 'Owner']],
    ['Server location', ['ip-geolocation'], ['Location']],
    ['Mail servers', ['dns-records'], ['MX']],
    ['Name servers', ['dns-records'], ['NS']],
    ['Subdomains found', ['crtsh'], ['Subdomains']],
    ['Certificate from', ['tls-certificate'], ['Issuer']],
    ['Open ports', ['shodan-internetdb'], ['Open ports']],
    ['Security headers', ['observatory'], ['Grade']],
    ['First archived', ['wayback'], ['First archived']],
    ['On a spam block list', ['dnsbl'], ['Listed on', 'Listed']],
  ],
  ip: [
    ['Owner', ['ip-rdap'], ['Owner', 'Network']],
    ['Internet provider', ['ip-geolocation'], ['ISP']],
    ['Location (approximate)', ['ip-geolocation'], ['Location']],
    ['Network', ['ripestat', 'ip-geolocation'], ['Origin network', 'ASN']],
    ['Host name', ['reverse-dns'], ['Hostnames'], 'None set'],
    ['Open ports', ['shodan-internetdb'], ['Open ports']],
    ['Known weaknesses', ['shodan-internetdb'], ['CVEs', 'Vulnerabilities']],
    ['Scans the internet', ['greynoise'], ['Internet scanner'], 'Not seen scanning'],
    ['On a spam block list', ['dnsbl'], ['Listed on', 'Listed']],
    ['Tor network', ['tor-exit'], ['Tor relay'], 'Not part of it'],
  ],
  wallet: [
    ['Balance', COINS, ['Balance']],
    ['Balance in US dollars', COINS, ['Balance (USD)']],
    ['Tokens (estimate)', COINS, ['Tokens (USD, estimate)', 'USDT (TRC-20)']],
    ['Coins on all chains', COINS, ['Coins on all chains (USD)']],
    ['Active on', COINS, ['Active on', 'Chain']],
    ['Transactions', COINS, ['Transactions']],
    ['Transactions sent', COINS, ['Transactions sent']],
    ['Last active', COINS, ['Last seen']],
    ['Possible time zone', COINS, ['Possible time zone']],
    ['US sanctions list', ['ofac-crypto'], [], 'Not listed', 'Listed'],
    ['Ransomware payments', ['ransomwhere'], [], 'Not listed', 'Listed'],
  ],
  image: [
    ['Taken', ['image-metadata'], ['Date taken']],
    ['Camera', ['image-metadata'], ['Camera']],
    ['Lens', ['image-metadata'], ['Lens']],
    ['Coordinates in the file', ['image-metadata'], ['GPS'], 'None'],
    ['Edited with', ['image-metadata'], ['Software']],
    ['Dimensions', ['image-file'], ['Dimensions']],
    ['Format', ['image-file'], ['Format']],
    ['File size', ['image-file'], ['Size']],
  ],
};

function factsOf(rec) {
  const by = new Map();
  for (const r of rec.results) if (!by.has(r.module)) by.set(r.module, r);
  const out = [];
  for (const [label, ids, fields, none, some] of FACTS[rec.type] || []) {
    const runs = ids.map((id) => by.get(id)).filter(Boolean);
    let done = false;
    for (const r of runs.filter((x) => x.status === 'found')) {
      const body = r.front_schemas[0]?.body || {};
      const text = some || fields.map((k) => body[k]).find(Boolean);
      if (text) {
        out.push({ label, text, source: r.name, state: some ? 'flag' : 'ok' });
        done = true;
        break;
      }
    }
    if (done || none === undefined || !runs.length) continue;
    const said = runs.find((r) => r.status === 'found' || r.status === 'not_found');
    if (said) out.push({ label, text: none, source: said.name, state: 'none' });
    else if (rec.status !== 'running') out.push({ label, text: runs.some((r) => r.status === 'error') ? 'Could not be checked' : 'Not checked', source: runs[0].name, state: 'failed' });
  }
  return out;
}

/** Everything the summary needs, built from a search record. Values are merged, with the sources that gave them. */
export function digest(rec) {
  const own = `${rec.type}:${keyOf(rec.type, rec.query)}`;
  const groups = { name: new Map(), username: new Map(), email: new Map(), phone: new Map(), hint: new Map(), place: new Map(), company: new Map(), domain: new Map(), ip: new Map(), wallet: new Map() };
  const put = (type, value, source, url) => {
    const v = squash(value);
    const k = keyOf(type, v);
    if (!groups[type] || !k || v.length > 160 || `${type}:${k}` === own) return;
    // A display name that only repeats the username says nothing new.
    if (type === 'name' && rec.type === 'username' && k === keyOf('username', rec.query)) return;
    if (!groups[type].has(k)) groups[type].set(k, { type, value: v, sources: [] });
    const { sources } = groups[type].get(k);
    if (!sources.some((s) => s.name === source)) sources.push({ name: source, url });
  };

  const accounts = [];
  const photos = new Map();
  const bios = new Map();
  const manual = [];
  const ideas = [];
  const breaches = [];
  const mentions = [];
  const charts = [];
  const tables = [];
  for (const r of rec.results) {
    if (r.status !== 'found') continue;
    if (r.kind === 'links') {
      for (const f of r.front_schemas) {
        if (f.links.length) manual.push({ title: r.name, note: f.subtitle, links: f.links });
        ideas.push(...f.pivots);
      }
      continue;
    }
    r.front_schemas.forEach((f, i) => {
      const spec = r.spec_format[i] || {};
      const url = f.profile_url;
      if (r.kind === 'account') {
        accounts.push({ name: r.name, category: r.category, title: f.title, handle: spec.username?.value, url, image: f.image, weak: !r.reliable_source, derived: r.derived, created: f.timeline.registered_date, seen: f.timeline.last_seen_date });
        put('name', spec.name?.value, r.name, url);
        put('place', spec.location?.value, r.name, url);
        for (const v of spec.platform_variables || []) if (typeof v.value === 'string' && /^(company|organi[sz]ation|employer|affiliations?|workplace)$/.test(v.key)) put('company', v.value, r.name, url);
        if (f.bio && !bios.has(f.bio)) bios.set(f.bio, { text: f.bio, source: r.name, url });
        if (f.image && !photos.has(f.image)) photos.set(f.image, { image: f.image, source: r.name, title: f.title, url });
      }
      for (const k of ['email_hint', 'phone_hint']) if (spec[k]) for (const v of [spec[k].value].flat()) put('hint', v, r.name, url);
      for (const p of f.pivots) put(p.type, p.value, p.label && r.kind !== 'account' ? `${r.name}: ${p.label}` : r.name, url);
      if (['hibp', 'xposedornot', 'infostealer-check'].includes(r.module)) breaches.push(...f.timeline.events.map((e) => ({ date: e.date, title: e.title.replace(/^Appeared in breach: /, ''), detail: e.detail, source: r.name })));
      if (['ransomware-live', 'breach-catalogue'].includes(r.module)) mentions.push({ title: f.title, date: f.timeline.events[0]?.date, where: f.body['Keyword found in'] || (r.module === 'breach-catalogue' ? 'A known data breach' : ''), detail: f.body.Group ? `Claimed by the group ${f.body.Group}. Not confirmed.` : f.body['Exposed data'], url, source: r.name });
      if (f.chart?.values) charts.push({ ...f.chart, source: r.name });
      if (f.table?.rows?.length) tables.push({ ...f.table, source: r.name });
    });
  }

  const most = (a, b) => b.sources.length - a.sources.length;
  const values = Object.fromEntries(Object.entries(groups).map(([type, m]) => [type, [...m.values()].sort(most)]));
  // The same breach can come from two services.
  const seen = new Set();
  const uniqueBreaches = breaches.filter((b) => !seen.has(keyOf('', b.title + b.date.slice(0, 7))) && seen.add(keyOf('', b.title + b.date.slice(0, 7)))).sort((a, b) => b.date.localeCompare(a.date));
  const dated = accounts.filter((a) => a.created && !a.derived).sort((a, b) => a.created.localeCompare(b.created));
  const active = accounts.filter((a) => a.seen && !a.derived).sort((a, b) => b.seen.localeCompare(a.seen));
  return {
    facts: factsOf(rec),
    accounts: accounts.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
    photos: [...photos.values()],
    values,
    bios: [...bios.values()],
    breaches: uniqueBreaches,
    mentions,
    charts,
    tables,
    ideas,
    manual,
    oldest: dated[0] || null,
    latest: active[0] || null,
  };
}

/** Every dated thing in a search, oldest first. kind: created, seen or event. */
export function eventsOf(rec) {
  const list = [];
  const seen = new Set();
  const put = (e) => {
    const k = `${e.date}|${e.title}|${e.source}|${e.who || ''}`;
    if (!e.date || seen.has(k)) return;
    seen.add(k);
    list.push(e);
  };
  for (const r of rec.results) {
    if (r.status !== 'found') continue;
    for (const f of r.front_schemas) {
      const base = { source: r.name, url: f.profile_url, who: r.kind === 'account' ? f.title : undefined };
      if (r.kind === 'account') {
        put({ ...base, kind: 'created', date: f.timeline.registered_date, title: 'Account created' });
        put({ ...base, kind: 'seen', date: f.timeline.last_seen_date, title: 'Last seen active' });
      }
      for (const e of f.timeline.events) put({ ...base, kind: 'event', date: e.date, title: e.title, detail: e.detail });
    }
  }
  return list.sort((a, b) => a.date.localeCompare(b.date));
}

/** Places in a search. Those with lat and lng are exact; the others are names that still have to be looked up. */
export function placesOf(rec) {
  const exact = [];
  const named = new Map();
  for (const r of rec.results) {
    if (r.status !== 'found') continue;
    r.front_schemas.forEach((f, i) => {
      const spec = r.spec_format[i] || {};
      const from = { source: r.name, who: r.kind === 'account' ? f.title : undefined, url: f.profile_url, note: f.body['Map precision'] };
      const at = spec.coordinates?.value;
      const label = squash(spec.location?.value);
      if (at) exact.push({ lat: at.lat, lng: at.lng, label: label || f.body.GPS || 'Coordinates', from: [from] });
      else if (label && label.length <= 120) {
        const k = keyOf('place', label);
        if (!named.has(k)) named.set(k, { label, from: [] });
        named.get(k).from.push(from);
      }
    });
  }
  return { exact, named: [...named.values()] };
}

// ---------------------------------------------------------------- board
export const nodeId = (type, value) => `${type}:${keyOf(type, value)}`;
const node = (type, value, extra = {}) => ({ id: nodeId(type, value), type, value: squash(value), label: squash(value), ...extra });
export const rootOf = (rec) => node(rec.type, rec.query || rec.display, { label: rec.display, ...(rec.type === 'image' && rec.query && { url: rec.query, image: rec.query }) });
const accountNode = (name, title, url, image) => node('account', url || `${name} ${title || ''}`, { label: title || name, sub: name, url, image });
const LINKED = new Set(['username', 'name', 'email', 'phone', 'domain', 'ip', 'wallet']);

/** One result card as board items: what was searched, the account or fact, and the values on the card. */
export function cardGraph(rec, r, f) {
  const root = rootOf(rec);
  const nodes = [root];
  const edges = [];
  let at = root;
  if (r.kind === 'account') {
    at = accountNode(r.name, f.title, f.profile_url, f.image);
    nodes.push(at);
    edges.push({ from: root.id, to: at.id, label: r.derived ? 'Follow-up search' : '' });
  }
  for (const p of f.pivots.filter((x) => LINKED.has(x.type)).slice(0, 12)) {
    const n = node(p.type, p.value);
    if (n.id === root.id) continue;
    nodes.push(n);
    edges.push({ from: at.id, to: n.id, label: r.kind === 'account' ? '' : r.name });
  }
  return { nodes, edges };
}

/** A whole search as board items. Values seen on several accounts end up linked to each of them. */
export function searchGraph(rec) {
  const nodes = new Map();
  const edges = [];
  const shared = new Map(); // names and usernames are only added when more than one source gives them
  for (const r of rec.results) if (r.status === 'found' && r.kind !== 'links') for (const f of r.front_schemas) for (const p of f.pivots) shared.set(nodeId(p.type, p.value), (shared.get(nodeId(p.type, p.value)) || 0) + 1);
  for (const r of rec.results) {
    if (r.status !== 'found' || r.kind === 'links' || !r.reliable_source) continue;
    for (const f of r.front_schemas) {
      const g = cardGraph(rec, r, f);
      const drop = new Set(g.nodes.filter((n) => ['username', 'name'].includes(n.type) && n.id !== g.nodes[0].id && shared.get(n.id) < 2).map((n) => n.id));
      for (const n of g.nodes) if (!drop.has(n.id) && !nodes.has(n.id)) nodes.set(n.id, n);
      edges.push(...g.edges.filter((e) => !drop.has(e.to)));
    }
  }
  if (!nodes.size) nodes.set(rootOf(rec).id, rootOf(rec));
  return { nodes: [...nodes.values()], edges };
}
