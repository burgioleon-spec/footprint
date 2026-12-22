// Further email, phone, name, domain, IP and wallet lookups from open data and official APIs.
import net from 'node:net';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { isPrivateIp } from '../http.js';
import { enc, iso, keep, unique } from './util.js';
import { nameMatches } from './name.js';
import { resolveEvm } from './wallet.js';

const DAY = 24 * 3600e3;

// ---- Google's libphonenumber data files: area, carrier and time zone by number prefix
const LPN = 'https://raw.githubusercontent.com/google/libphonenumber/master/resources';
const prefixFiles = new Map();
function prefixTable(http, path) {
  if (!prefixFiles.has(path)) {
    const p = http.text(`${LPN}/${path}`, { timeout: 12000 }).then((r) => {
      const map = new Map();
      for (const line of (r?.text || '').split(/\r?\n/)) {
        const m = line.match(/^(\d+)\|(.+)$/);
        if (m) map.set(m[1], m[2].trim());
      }
      return map;
    });
    p.catch(() => prefixFiles.delete(path));
    prefixFiles.set(path, p);
  }
  return prefixFiles.get(path);
}
function longestPrefix(map, digits) {
  for (let n = digits.length; n > 0; n--) {
    const hit = map.get(digits.slice(0, n));
    if (hit) return hit;
  }
  return undefined;
}

// ---- OFAC Specially Designated Nationals list (US Treasury, public CSV)
function csvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((v) => (v.trim() === '-0-' ? '' : v.trim()));
}
const TITLES = /^(dr|mr|mrs|ms|sir|gen|general|col|colonel|maj|major|capt|captain|lt|sheikh|shaykh|hajji|haji|mullah|maulavi|mawlawi|prof|jr|sr|ii|iii)$/i;
const sdnPeople = keep(DAY / 2, async (http) => {
  const r = await http.text('https://www.treasury.gov/ofac/downloads/sdn.csv', { timeout: 25000, maxBytes: 30_000_000 });
  const people = [];
  for (const line of (r?.text || '').split(/\r?\n/)) {
    if (!/"individual"/.test(line)) continue;
    const [id, name, , program, title, , , , , , , remarks] = csvLine(line);
    const [last, first = ''] = name.split(/,\s*/);
    const full = `${first} ${last}`.split(/\s+/).filter((w) => !TITLES.test(w.replace(/\./g, ''))).join(' ');
    // Remarks can include ID and passport numbers, so only these three facts are kept.
    const pick = (re) => remarks?.match(re)?.[1]?.trim();
    people.push({ id, listed: name, full, program: program.replace(/\] \[/g, ', '), title, born: pick(/\bDOB ([^;.]+)/), birthplace: pick(/\bPOB ([^;.]+)/), nationality: pick(/\bnationality ([^;.]+)/) });
  }
  if (!people.length) throw new Error('Could not read the OFAC list');
  return people;
});

// ---- Ransomwhere: open dataset of ransomware payment addresses
const ransomwhere = keep(DAY / 2, async (http) => {
  const d = await http.search('https://api.ransomwhe.re/export', { timeout: 25000, maxBytes: 40_000_000, shared: true });
  if (!d.result?.length) throw new Error('The list of ransom payments is empty');
  return new Map(d.result.map((x) => [x.address.toLowerCase(), { ...x, transactions: x.transactions?.length || 0 }]));
});

const manual = (id, types, title, subtitle, build) => ({
  id,
  name: 'Check by hand',
  category: 'Manual checks',
  kind: 'links',
  types,
  async run(ctx) {
    const links = build(ctx);
    return links ? { title, subtitle, links: links.map(([label, url]) => ({ label, url })) } : null;
  },
});

export default [
  // ------------------------------------------------------------- email
  {
    id: 'orcid-email',
    name: 'ORCID',
    category: 'Research',
    types: ['email'],
    test: { negative: 'no-such-mailbox-qzxv8k2m9wplt@example.com' },
    async run({ query, http }) {
      const r = await http.search(`https://pub.orcid.org/v3.0/expanded-search/?q=${enc(`email:"${query.replace(/["\\]/g, '')}"`)}&rows=5`, { needs: 'num-found' });
      const rows = (r?.['expanded-result'] || []).filter((x) => (x.email || []).some((e) => e.toLowerCase() === query));
      return rows.map((x) => ({
        id: x['orcid-id'],
        name: [x['given-names'], x['family-names']].filter(Boolean).join(' '),
        first_name: x['given-names'],
        last_name: x['family-names'],
        email: query,
        profile_url: `https://orcid.org/${x['orcid-id']}`,
        extra: { Institutions: unique(x['institution-name'] || []).slice(0, 5).join(', ') || undefined, 'Other names': (x['other-name'] || []).join(', ') || undefined },
        tags: ['Researcher'],
        raw: x,
      }));
    },
  },
  {
    id: 'npm-email',
    name: 'npm',
    category: 'Development',
    types: ['email'],
    test: { positive: 'ts-npm-types@microsoft.com', negative: 'no-such-mailbox-qzxv8k2m9wplt@example.com' },
    async run({ query, http }) {
      const r = await http.search(`https://registry.npmjs.org/-/v1/search?text=${enc(query)}&size=25`, { needs: 'objects' });
      const people = new Map();
      for (const { package: p } of r?.objects || []) {
        for (const m of [p.publisher, ...(p.maintainers || [])]) {
          if (m?.username && m.email?.toLowerCase() === query) people.set(m.username, [...(people.get(m.username) || []), p.name]);
        }
      }
      return [...people].slice(0, 5).map(([username, packages]) => ({ username, email: query, profile_url: `https://www.npmjs.com/~${username}`, extra: { Packages: unique(packages).slice(0, 12).join(', ') }, tags: ['Package maintainer'], raw: { username, packages: unique(packages) } }));
    },
  },
  {
    id: 'infostealer-check',
    name: 'Infostealer exposure',
    category: 'Breaches',
    kind: 'analysis',
    types: ['email'],
    test: { negative: 'postmaster@mozilla.org' },
    async run({ query, http }) {
      const d = await http.json(`https://cavalier.hudsonrock.com/api/json/v2/osint-tools/search-by-email?email=${enc(query)}`, { needs: 'stealers', notFound: [400, 404] });
      const hits = d?.stealers || [];
      if (!hits.length) return null;
      // Only the fact and date of the infection are kept: no passwords, logins, IPs or device names.
      const dates = hits.map((h) => iso(h.date_compromised)).filter(Boolean).sort();
      return {
        email: query,
        breach: true,
        extra: { 'Infected devices': hits.length, 'First infection': dates[0], 'Latest infection': dates[dates.length - 1], 'Operating system': unique(hits.map((h) => h.operating_system)).join(', ') || undefined, Advice: 'Passwords saved on that device should be treated as exposed and changed.' },
        tags: ['Infostealer malware'],
        links: [{ label: 'About this data (Hudson Rock)', url: 'https://www.hudsonrock.com/free-tools' }],
        events: dates.map((date) => ({ date, title: 'Device infected by password-stealing malware' })),
        raw: { infections: hits.map((h) => ({ date: h.date_compromised, operating_system: h.operating_system })) },
      };
    },
  },
  manual('email-manual', ['email'], 'Open these yourself', 'Search engines and services that need a person to use them.', ({ query }) => [
    ['Have I Been Pwned', 'https://haveibeenpwned.com/'],
    ['Google search', `https://www.google.com/search?q=${enc(`"${query}"`)}`],
    ['DuckDuckGo search', `https://duckduckgo.com/?q=${enc(`"${query}"`)}`],
    ['GitHub code search', `https://github.com/search?type=code&q=${enc(`"${query}"`)}`],
  ]),

  // ------------------------------------------------------------- phone
  {
    id: 'phone-area',
    name: 'Area and original carrier',
    category: 'Phone',
    kind: 'analysis',
    types: ['phone'],
    test: { positive: '+442079460000' },
    async run({ query, http }) {
      const p = parsePhoneNumberFromString(query);
      if (!p) return null;
      const digits = p.number.replace(/\D/g, '');
      const code = p.countryCallingCode;
      const silent = [];
      const rest = (what, table) => table.catch(() => (silent.push(what), new Map()));
      const [area, carrier, zones] = await Promise.all([rest('areas', prefixTable(http, `geocoding/en/${code}.txt`)), rest('carriers', prefixTable(http, `carrier/en/${code}.txt`)), prefixTable(http, 'timezones/map_data.txt')]);
      if (!zones.size) throw new Error('The list of number ranges could not be read');
      const place = longestPrefix(area, digits);
      const net1 = longestPrefix(carrier, digits);
      const tz = (longestPrefix(zones, digits) || '').split('&').filter(Boolean);
      if (!place && !net1 && !tz.length) {
        if (silent.length) throw new Error(`Could not load the list of ${silent.join(' and ')}`);
        return null;
      }
      const now = tz.length && tz.length <= 6 ? unique(tz.map((z) => new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: '2-digit', minute: '2-digit' }).format(new Date()))).join(' / ') : undefined;
      return {
        location: place,
        extra: { 'Number area': place, 'Original carrier': net1, 'Time zones': tz.length > 6 ? `${tz.length} possible` : tz.join(', ') || undefined, 'Local time at search': now, 'Could not load': silent.length ? `The list of ${silent.join(' and ')}` : undefined, Note: 'Read from the number range. The owner may have moved, or kept the number when changing carrier.' },
        tags: [place, net1],
        raw: { area: place, carrier: net1, timezones: tz },
      };
    },
  },
  {
    id: 'fcc-complaints',
    name: 'FCC complaints (US)',
    category: 'Reputation',
    kind: 'analysis',
    types: ['phone'],
    timeout: 28000,
    test: { positive: '+12025550143', negative: '+12025550199' }, // both reserved for fiction; pranksters spoof the first
    async run({ query, http }) {
      const m = query.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
      if (!m) return null;
      const n = `${m[1]}-${m[2]}-${m[3]}`;
      const where = enc(`caller_id_number='${n}' OR advertiser_business_phone_number='${n}'`);
      const rows = await http.search(`https://opendata.fcc.gov/resource/3xyp-aqkj.json?$where=${where}&$order=ticket_created%20DESC&$limit=200&$select=ticket_created,issue_type,issue,type_of_call_or_messge,caller_id_number,state`, { needs: Array, timeout: 26000 });
      if (!Array.isArray(rows) || !rows.length) return null;
      const dates = rows.map((r) => iso(r.ticket_created)).filter(Boolean);
      const count = (key) => Object.entries(rows.reduce((o, r) => (r[key] ? { ...o, [r[key]]: (o[r[key]] || 0) + 1 } : o), {})).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, c]) => `${k} (${c})`).join(', ') || undefined;
      return {
        extra: { Complaints: rows.length === 200 ? '200 or more' : rows.length, Issues: count('issue'), 'Kind of call': count('type_of_call_or_messge'), 'Reported from': count('state'), Latest: dates[0], Earliest: dates[dates.length - 1], Note: 'Caller ID can be faked, so a complaint does not prove who called.' },
        tags: [`${rows.length === 200 ? '200+' : rows.length} complaints`],
        events: dates.slice(0, 10).map((date) => ({ date, title: 'Complaint filed with the FCC about this number' })),
        links: [{ label: 'FCC consumer complaints data', url: 'https://opendata.fcc.gov/Consumer/CGB-Consumer-Complaints-Data/3xyp-aqkj' }],
        raw: rows.slice(0, 50),
      };
    },
  },

  // ------------------------------------------------------------- name
  {
    id: 'openlibrary',
    name: 'Open Library',
    category: 'Public records',
    types: ['name'],
    test: { positive: 'Ada Lovelace' },
    async run({ query, http, options }) {
      const d = await http.search(`https://openlibrary.org/search/authors.json?q=${enc(query)}&limit=20`, { needs: 'docs' });
      const rows = (d?.docs || []).filter((a) => nameMatches(query, a.name, options.exactName)).slice(0, 5);
      return rows.map((a) => ({
        id: a.key,
        name: a.name,
        profile_url: `https://openlibrary.org/authors/${a.key}`,
        extra: { Born: a.birth_date, Died: a.death_date, 'Best-known work': a.top_work, Works: a.work_count, Subjects: (a.top_subjects || []).slice(0, 5).join(', ') || undefined },
        tags: ['Author'],
        raw: a,
      }));
    },
  },
  {
    id: 'npi-registry',
    name: 'US health provider registry',
    category: 'Public records',
    types: ['name'],
    test: { negative: 'Qzxvk Wplthhh' },
    async run({ query, http, meta }) {
      const first = meta?.first || query.split(' ')[0];
      const last = meta?.last || query.split(' ').pop();
      if (!first || !last || first === last) throw new Error('Needs a first and a last name');
      const d = await http.search(`https://npiregistry.cms.hhs.gov/api/?version=2.1&enumeration_type=NPI-1&first_name=${enc(first)}&last_name=${enc(last)}&limit=100`, { needs: 'results' });
      const same = (a, b) => String(a || '').toLowerCase() === b.toLowerCase();
      const rows = (d?.results || []).filter((r) => same(r.basic?.first_name, first) && same(r.basic?.last_name, last));
      return rows.slice(0, 6).map((r) => {
        // Practice town only. The registry's mailing address can be a home address, so it is left out.
        const a = (r.addresses || []).find((x) => x.address_purpose === 'LOCATION') || {};
        const main = (r.taxonomies || []).find((t) => t.primary) || r.taxonomies?.[0];
        return {
          id: r.number,
          name: [r.basic.first_name, r.basic.middle_name, r.basic.last_name].filter(Boolean).join(' '),
          location: [a.city, a.state, a.country_name].filter(Boolean).join(', ') || undefined,
          profile_url: `https://npiregistry.cms.hhs.gov/provider-view/${r.number}`,
          creation_date: iso(r.basic.enumeration_date),
          extra: { Specialty: main?.desc, Credential: r.basic.credential, 'Licence state': main?.state, NPI: r.number, 'Same-name providers': rows.length },
          tags: ['Health provider'],
          raw: { number: r.number, credential: r.basic.credential, taxonomies: (r.taxonomies || []).map((t) => t.desc) },
        };
      });
    },
  },
  {
    id: 'ofac-name',
    name: 'OFAC sanctions list',
    category: 'Screening',
    kind: 'analysis',
    types: ['name'],
    timeout: 28000,
    test: { positive: 'Vladimir Vladimirovich Putin', negative: 'Ada Lovelace' },
    async run({ query, http }) {
      const people = await sdnPeople(http);
      const rows = people.filter((p) => nameMatches(query, p.full, false)).slice(0, 8);
      return rows.map((p) => ({
        id: p.id,
        name: p.full,
        profile_url: `https://sanctionssearch.ofac.treas.gov/Details.aspx?id=${p.id}`,
        location: p.nationality,
        extra: { 'Name match': nameMatches(query, p.full, true) ? 'Full name' : 'First and last name only', Programme: p.program, Role: p.title || undefined, Born: p.born, Birthplace: p.birthplace, Nationality: p.nationality, Note: 'A shared name does not mean it is the same person. Compare the birth date.' },
        tags: ['On the OFAC list'],
        raw: p,
      }));
    },
  },
  manual('name-manual', ['name'], 'Open these yourself', 'These sites need a person, or refuse automated searches.', ({ query }) => {
    const q = enc(query);
    const quoted = enc(`"${query}"`);
    return [
      ['Google', `https://www.google.com/search?q=${quoted}`],
      ['LinkedIn people', `https://www.linkedin.com/search/results/people/?keywords=${q}`],
      ['Facebook people', `https://www.facebook.com/search/people/?q=${q}`],
      ['X people', `https://x.com/search?q=${q}&f=user`],
      ['OpenCorporates officers', `https://opencorporates.com/officers?q=${q}`],
      ['Google Scholar', `https://scholar.google.com/scholar?q=${quoted}`],
      ['Google News', `https://news.google.com/search?q=${quoted}`],
      ['SEC filings (US)', `https://www.sec.gov/edgar/search/#/q=${quoted}`],
    ];
  }),

  // ------------------------------------------------------------- domain
  {
    id: 'observatory',
    name: 'Security headers (MDN Observatory)',
    category: 'Web',
    kind: 'analysis',
    types: ['domain'],
    timeout: 25000,
    test: { positive: 'mozilla.org' },
    async run({ query, http }) {
      const d = await http.json(`https://observatory-api.mdn.mozilla.net/api/v2/scan?host=${enc(query)}`, { needs: 'grade', method: 'POST', timeout: 24000, notFound: [400, 422] });
      if (!d || !d.grade) return null;
      return { profile_url: d.details_url, extra: { Grade: d.grade, Score: `${d.score} / 100`, 'Tests passed': `${d.tests_passed} of ${d.tests_quantity}`, Scanned: iso(d.scanned_at) }, tags: [`Grade ${d.grade}`], raw: d };
    },
  },
  {
    id: 'virustotal',
    name: 'VirusTotal',
    category: 'Reputation',
    kind: 'analysis',
    types: ['domain', 'ip'],
    requires: ['VIRUSTOTAL_API_KEY'],
    test: { positive: 'example.com' },
    async run({ query, type, http, env }) {
      const kind = type === 'ip' ? 'ip_addresses' : 'domains';
      const a = (await http.json(`https://www.virustotal.com/api/v3/${kind}/${enc(query)}`, { needs: 'data.attributes', headers: { 'x-apikey': env.VIRUSTOTAL_API_KEY } }))?.data?.attributes;
      if (!a) return null;
      const s = a.last_analysis_stats || {};
      const bad = (s.malicious || 0) + (s.suspicious || 0);
      return {
        profile_url: `https://www.virustotal.com/gui/${type === 'ip' ? 'ip-address' : 'domain'}/${query}`,
        last_seen: iso(a.last_analysis_date),
        extra: { 'Flagged by': `${bad} of ${Object.values(s).reduce((x, y) => x + y, 0)} scanners`, 'Community score': a.reputation, Categories: unique(Object.values(a.categories || {})).join(', ') || undefined, Registrar: a.registrar, Owner: a.as_owner, Country: a.country },
        tags: [bad ? `Flagged by ${bad}` : 'Not flagged', ...(a.tags || [])],
        raw: { last_analysis_stats: s, reputation: a.reputation, categories: a.categories, tags: a.tags },
      };
    },
  },
  manual('domain-manual', ['domain'], 'Open these yourself', 'More places that hold records about domains.', ({ query }) => {
    const q = enc(query);
    return [
      ['ICANN Lookup', `https://lookup.icann.org/en/lookup?name=${q}`],
      ['SecurityTrails', `https://securitytrails.com/domain/${q}/dns`],
      ['BuiltWith', `https://builtwith.com/${q}`],
      ['Shodan', `https://www.shodan.io/search?query=${enc(`hostname:${query}`)}`],
      ['Censys', `https://search.censys.io/search?resource=hosts&q=${q}`],
      ['VirusTotal', `https://www.virustotal.com/gui/domain/${q}`],
      ['Pages Google has indexed', `https://www.google.com/search?q=${enc(`site:${query}`)}`],
    ];
  }),

  // ------------------------------------------------------------- IP
  {
    id: 'ripestat',
    name: 'Routing (RIPEstat)',
    category: 'Network',
    kind: 'analysis',
    types: ['ip'],
    timeout: 25000,
    test: { positive: '8.8.8.8' },
    async run({ query, http }) {
      if (isPrivateIp(query)) return null;
      const call = (name, needs) => http.search(`https://stat.ripe.net/data/${name}/data.json?resource=${enc(query)}&sourceapp=footprint`, { needs, timeout: 23000, cacheTtl: 3600e3 }).then((r) => r.data);
      const [p, abuse] = await Promise.all([call('prefix-overview', 'data.announced'), call('abuse-contact-finder', 'data').catch(() => null)]);
      if (!p.announced) return null;
      const asns = p.asns || [];
      return {
        name: asns[0]?.holder,
        extra: { 'Announced prefix': p.resource, 'Origin network': asns.map((a) => `AS${a.asn} ${a.holder}`).join(', ') || undefined, 'Address block': p.block?.desc, 'Regional registry': abuse?.authoritative_rir?.toUpperCase(), 'Abuse contact': (abuse?.abuse_contacts || []).join(', ') || undefined },
        tags: asns.map((a) => `AS${a.asn}`),
        links: asns.slice(0, 3).map((a) => ({ label: `AS${a.asn} on RIPEstat`, url: `https://stat.ripe.net/AS${a.asn}` })),
        raw: p,
      };
    },
  },
  manual('ip-manual', ['ip'], 'Open these yourself', 'More places that hold records about IP addresses.', ({ query }) => {
    if (!net.isIP(query) || isPrivateIp(query)) return null;
    const q = enc(query);
    return [
      ['Shodan', `https://www.shodan.io/host/${q}`],
      ['Censys', `https://search.censys.io/hosts/${q}`],
      ['AbuseIPDB', `https://www.abuseipdb.com/check/${q}`],
      ['Cisco Talos', `https://talosintelligence.com/reputation_center/lookup?search=${q}`],
      ['VirusTotal', `https://www.virustotal.com/gui/ip-address/${q}`],
      ['Hurricane Electric BGP', `https://bgp.he.net/ip/${q}`],
    ];
  }),

  // ------------------------------------------------------------- wallet
  {
    id: 'ransomwhere',
    name: 'Ransomware payments (Ransomwhere)',
    category: 'Screening',
    kind: 'analysis',
    types: ['wallet'],
    timeout: 28000,
    test: { positive: '17TMc2UkVRSga2yYvuxSD9Q1XyB2EPRjTF', negative: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa' },
    async run({ query, http }) {
      const address = /\.eth$/i.test(query) ? (await resolveEvm(query, http))?.address : query;
      const hit = address && (await ransomwhere(http)).get(address.toLowerCase());
      if (!hit) return null;
      return {
        id: hit.address,
        extra: { 'Ransomware family': hit.family, Chain: hit.blockchain, 'Payments recorded': hit.transactions, 'Total received (USD at the time)': hit.balanceUSD ? `$${Math.round(hit.balanceUSD).toLocaleString('en-US')}` : undefined, Reported: iso(hit.createdAt) },
        tags: ['Ransomware payment address', hit.family],
        links: [{ label: 'Ransomwhere dataset', url: 'https://ransomwhe.re/' }],
        events: [{ date: hit.createdAt, title: `Reported as a ${hit.family} ransom address` }],
        raw: hit,
      };
    },
  },
  manual('wallet-manual', ['wallet'], 'Open these yourself', 'Report databases and explorers with their own labels.', ({ query }) => {
    const q = enc(query);
    return [
      ['Chainabuse reports', `https://www.chainabuse.com/address/${q}`],
      ['Arkham', `https://intel.arkm.com/explorer/address/${q}`],
      ['Blockchair', `https://blockchair.com/search?q=${q}`],
      ['OKLink', `https://www.oklink.com/multi-search#key=${q}`],
      ['Web search', `https://duckduckgo.com/?q=${enc(`"${query}"`)}`],
    ];
  }),
];
