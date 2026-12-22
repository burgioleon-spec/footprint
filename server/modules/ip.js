// IP address lookups.
import net from 'node:net';
import * as dns from '../dns.js';
import { isPrivateIp } from '../http.js';
import { domainsOf, enc, iso, unique } from './util.js';

function vcard(entity, field) {
  const f = (entity?.vcardArray?.[1] || []).find((x) => x[0] === field);
  const v = f?.[3];
  return Array.isArray(v) ? v.filter(Boolean).join(', ') : v || undefined;
}

function findEntity(entities, role, depth = 0) {
  for (const e of entities || []) {
    if ((e.roles || []).includes(role)) return e;
    if (depth < 2) {
      const n = findEntity(e.entities, role, depth + 1);
      if (n) return n;
    }
  }
  return undefined;
}

let torCache = { at: 0, set: null };
async function torExits(http) {
  if (torCache.set && Date.now() - torCache.at < 3600e3) return torCache.set;
  const r = await http.text('https://check.torproject.org/torbulkexitlist', { timeout: 15000 });
  const set = new Set((r?.text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => net.isIP(l)));
  torCache = { at: Date.now(), set };
  return set;
}

const DNSBLS = [
  ['zen.spamhaus.org', 'Spamhaus ZEN'],
  ['bl.spamcop.net', 'SpamCop'],
  ['b.barracudacentral.org', 'Barracuda'],
  ['psbl.surriel.com', 'PSBL'],
  ['dnsbl-1.uceprotect.net', 'UCEPROTECT L1'],
];

export default [
  {
    id: 'ip-geolocation',
    name: 'IP geolocation',
    category: 'Network',
    kind: 'analysis',
    types: ['ip'],
    test: { positive: '8.8.8.8' },
    async run({ query, http }) {
      if (isPrivateIp(query)) return { extra: { Scope: 'Private or reserved address (not routed on the internet)' }, tags: ['Private range'] };
      let d = await http.json(`https://ipwho.is/${enc(query)}`, { cacheTtl: 3600e3 }).catch(() => null);
      if (d && d.success !== false) {
        return {
          location: [d.city, d.region, d.country].filter(Boolean).join(', ') || undefined,
          coordinates: d.latitude !== undefined ? { lat: d.latitude, lng: d.longitude } : undefined,
          extra: {
            Country: d.country,
            Region: d.region,
            City: d.city,
            Postal: d.postal,
            ISP: d.connection?.isp,
            Organization: d.connection?.org,
            ASN: d.connection?.asn ? `AS${d.connection.asn}` : undefined,
            'Network domain': d.connection?.domain,
            'Time zone': d.timezone?.id ? `${d.timezone.id} (UTC${d.timezone.utc})` : undefined,
            'Map precision': 'City level at best; IP locations are approximate',
          },
          tags: [d.connection?.isp, d.country_code],
          pivots: [d.connection?.domain && { type: 'domain', value: d.connection.domain, label: 'Network owner domain' }],
          raw: d,
        };
      }
      d = await http.json(`https://ipapi.co/${enc(query)}/json/`, { cacheTtl: 3600e3 });
      if (d?.reserved) return null;
      if (!d || d.error) throw new Error(`Neither location source answered (${d?.reason || 'no data'})`);
      return {
        location: unique([d.city, d.region, d.country_name]).join(', ') || undefined,
        coordinates: d.latitude !== null && d.latitude !== undefined ? { lat: d.latitude, lng: d.longitude } : undefined,
        extra: { Country: d.country_name, Region: d.region, City: d.city, Postal: d.postal, ISP: d.org, ASN: d.asn, 'Time zone': d.timezone, 'Map precision': 'City level at best; IP locations are approximate' },
        tags: [d.org, d.country_code],
        raw: d,
      };
    },
  },
  {
    id: 'ip-rdap',
    name: 'Network owner (RDAP)',
    category: 'Registration',
    kind: 'analysis',
    types: ['ip'],
    test: { positive: '8.8.8.8' },
    async run({ query, http }) {
      if (isPrivateIp(query)) return null;
      const d = await http.json(`https://rdap.org/ip/${enc(query)}`, { notFound: [404, 400], headers: { accept: 'application/rdap+json, application/json' }, cacheTtl: 6 * 3600e3 });
      if (!d) return null;
      const registrant = findEntity(d.entities, 'registrant') || findEntity(d.entities, 'administrative');
      const abuse = findEntity(d.entities, 'abuse');
      const reg = (d.events || []).find((e) => e.eventAction === 'registration')?.eventDate;
      const changed = (d.events || []).find((e) => e.eventAction === 'last changed')?.eventDate;
      return {
        name: vcard(registrant, 'fn'),
        creation_date: iso(reg),
        profile_url: `https://client.rdap.org/?type=ip&object=${enc(query)}`,
        extra: {
          Network: d.name,
          Handle: d.handle,
          Range: d.startAddress && d.endAddress ? `${d.startAddress} - ${d.endAddress}` : undefined,
          CIDR: (d.cidr0_cidrs || []).map((c) => `${c.v4prefix || c.v6prefix}/${c.length}`).join(', ') || undefined,
          Country: d.country,
          Owner: vcard(registrant, 'fn'),
          'Abuse email': vcard(abuse, 'email'),
          'Abuse phone': vcard(abuse, 'tel'),
          Registered: iso(reg),
          Updated: iso(changed),
          Type: d.type,
        },
        events: [reg && { date: reg, title: 'Network block registered' }],
        pivots: [vcard(abuse, 'email') && { type: 'email', value: vcard(abuse, 'email'), label: 'Abuse contact' }],
        raw: { handle: d.handle, name: d.name, startAddress: d.startAddress, endAddress: d.endAddress, country: d.country, events: d.events },
      };
    },
  },
  {
    id: 'reverse-dns',
    name: 'Reverse DNS',
    category: 'Network',
    kind: 'analysis',
    types: ['ip'],
    test: { positive: '8.8.8.8' },
    async run({ query }) {
      const names = await dns.reverse(query);
      if (!names.length) return null;
      const domains = domainsOf(names);
      return {
        extra: { Hostnames: names.join(', ') },
        pivots: domains.map((d) => ({ type: 'domain', value: d, label: 'Reverse DNS domain' })),
        raw: { names },
      };
    },
  },
  {
    id: 'shodan-internetdb',
    name: 'Shodan InternetDB',
    category: 'Exposure',
    kind: 'analysis',
    types: ['ip'],
    test: { positive: '8.8.8.8' },
    async run({ query, http }) {
      if (!net.isIPv4(query) || isPrivateIp(query)) return null;
      const d = await http.json(`https://internetdb.shodan.io/${enc(query)}`, { notFound: [404] });
      if (!d || (!d.ports?.length && !d.hostnames?.length)) return null;
      return {
        profile_url: `https://www.shodan.io/host/${query}`,
        extra: { 'Open ports': (d.ports || []).join(', ') || undefined, Hostnames: (d.hostnames || []).join(', ') || undefined, Software: (d.cpes || []).slice(0, 10).join(', ') || undefined, Tags: (d.tags || []).join(', ') || undefined, 'Known vulnerabilities': (d.vulns || []).length || undefined, CVEs: (d.vulns || []).slice(0, 15).join(', ') || undefined },
        tags: [...(d.tags || []), d.vulns?.length ? `${d.vulns.length} CVEs` : undefined],
        pivots: domainsOf(d.hostnames).slice(0, 5).map((h) => ({ type: 'domain', value: h, label: 'Hostname' })),
        raw: d,
      };
    },
  },
  {
    id: 'tor-exit',
    name: 'Tor exit node',
    category: 'Anonymity',
    kind: 'analysis',
    types: ['ip'],
    test: { negative: '8.8.8.8' },
    async run({ query, http }) {
      const set = await torExits(http);
      if (!set.has(query)) return null;
      return { extra: { 'Tor exit node': true, Note: 'Traffic from this address comes from the Tor network, not from the person who sent it.' }, tags: ['Tor exit node'], raw: { tor: true } };
    },
  },
  {
    id: 'dnsbl',
    name: 'Spam blocklists',
    category: 'Reputation',
    kind: 'analysis',
    types: ['ip'],
    test: { positive: '8.8.8.8' },
    async run({ query }) {
      if (!net.isIPv4(query) || isPrivateIp(query)) return null;
      const rev = query.split('.').reverse().join('.');
      const answers = await Promise.all(
        DNSBLS.map(async ([zone, label]) => {
          try {
            const a = await dns.resolve4(`${rev}.${zone}`);
            // 127.255.255.x means the list refused to answer (it does this to public DNS servers).
            if (a.some((x) => x.startsWith('127.255.255.'))) return { label, state: 'refused' };
            const codes = a.filter((x) => x.startsWith('127.'));
            return codes.length ? { label, state: 'listed', codes } : { label, state: 'clear' };
          } catch {
            return { label, state: 'failed' };
          }
        }),
      );
      const names = (state) => answers.filter((x) => x.state === state).map((x) => x.label);
      const listed = answers.filter((x) => x.state === 'listed');
      const clear = names('clear');
      const unanswered = [...names('refused'), ...names('failed')];
      if (!listed.length && !clear.length) throw new Error('None of the blocklists answered');
      return {
        extra: {
          Listed: listed.length > 0,
          'Listed on': listed.map((h) => `${h.label} (${h.codes.join(', ')})`).join(', ') || undefined,
          'Not listed on': clear.join(', ') || undefined,
          'No answer from': unanswered.length ? `${unanswered.join(', ')} (some lists refuse public DNS servers)` : undefined,
        },
        tags: listed.length ? listed.map((h) => `Listed: ${h.label}`) : [`Clear on ${clear.length} of ${DNSBLS.length} lists`],
        raw: { answers },
      };
    },
  },
  {
    id: 'greynoise',
    name: 'GreyNoise',
    category: 'Reputation',
    kind: 'analysis',
    types: ['ip'],
    test: { positive: '71.6.135.131', negative: '8.8.8.8' }, // a Shodan scanner; Google DNS
    async run({ query, http, env }) {
      if (isPrivateIp(query)) return null;
      const headers = env.GREYNOISE_API_KEY ? { key: env.GREYNOISE_API_KEY } : {};
      const d = await http.json(`https://api.greynoise.io/v3/community/${enc(query)}`, { headers, notFound: [404] });
      if (!d || (!d.noise && !d.riot)) return null;
      return {
        name: d.name && d.name !== 'unknown' ? d.name : undefined,
        last_seen: iso(d.last_seen),
        profile_url: d.link,
        extra: { 'Internet scanner': d.noise, 'Known benign service': d.riot, Classification: d.classification, Name: d.name, 'Last seen': d.last_seen },
        tags: [d.classification, d.riot && 'Known service', d.noise && 'Scanner'],
        raw: d,
      };
    },
  },
  {
    id: 'abuseipdb',
    name: 'AbuseIPDB',
    category: 'Reputation',
    kind: 'analysis',
    types: ['ip'],
    requires: ['ABUSEIPDB_API_KEY'],
    test: { positive: '8.8.8.8' },
    async run({ query, http, env }) {
      const r = await http.search(`https://api.abuseipdb.com/api/v2/check?ipAddress=${enc(query)}&maxAgeInDays=365`, { headers: { key: env.ABUSEIPDB_API_KEY } });
      const d = r?.data;
      if (!d) return null;
      return {
        last_seen: iso(d.lastReportedAt),
        profile_url: `https://www.abuseipdb.com/check/${query}`,
        extra: { 'Abuse confidence': `${d.abuseConfidenceScore}%`, Reports: d.totalReports, 'Distinct reporters': d.numDistinctUsers, 'Usage type': d.usageType, ISP: d.isp, Domain: d.domain, Tor: d.isTor, Whitelisted: d.isWhitelisted },
        tags: [d.abuseConfidenceScore >= 50 && 'Reported for abuse', d.isTor && 'Tor', d.usageType],
        raw: d,
      };
    },
  },
];
