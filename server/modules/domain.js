// Domain lookups.
import tls from 'node:tls';
import * as dns from '../dns.js';
import { HttpError, assertAnswer, assertPublicUrl, describeStatus, fetchPublic } from '../http.js';
import { cardField, domainRegistration, findEntity } from './rdap.js';
import { enc, iso, metaContent, htmlTitle, findEmails, registrable, socialPivot, unique, stripHtml } from './util.js';

function rdapEvents(events) {
  const get = (action) => (events || []).find((e) => e.eventAction === action)?.eventDate;
  return { registered: get('registration'), expires: get('expiration'), changed: get('last changed') || get('last update of RDAP database') };
}

const TECH = [
  [/wp-content|wp-includes/i, 'WordPress'],
  [/cdn\.shopify\.com|Shopify\.theme/i, 'Shopify'],
  [/static\.wixstatic\.com|wix\.com/i, 'Wix'],
  [/squarespace\.com|static1\.squarespace/i, 'Squarespace'],
  [/__NEXT_DATA__|\/_next\/static/i, 'Next.js'],
  [/\/_nuxt\//i, 'Nuxt'],
  [/data-reactroot|react-dom/i, 'React'],
  [/ng-version=/i, 'Angular'],
  [/webflow\.com/i, 'Webflow'],
  [/ghost\.org|ghost-(?:url|api)/i, 'Ghost'],
  [/Drupal\.settings|\/sites\/default\/files/i, 'Drupal'],
  [/joomla/i, 'Joomla'],
  [/gtag\(|googletagmanager\.com/i, 'Google Tag Manager / Analytics'],
  [/hotjar\.com/i, 'Hotjar'],
  [/cloudflareinsights|cdn-cgi\//i, 'Cloudflare'],
  [/hubspot/i, 'HubSpot'],
];

export default [
  {
    id: 'dns-records',
    name: 'DNS records',
    category: 'Infrastructure',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'mozilla.org' },
    async run({ query }) {
      // The address lookup decides whether DNS works at all; a failure there is an error, not "no records".
      const a = await dns.resolve4(query);
      const silent = [];
      const rest = (type, lookup) => lookup.catch(() => (silent.push(type), []));
      const [aaaa, mx, ns, txt, cname, caa, start, dmarc] = await Promise.all([
        rest('AAAA', dns.resolve6(query)),
        rest('MX', dns.resolveMx(query)),
        rest('NS', dns.resolveNs(query)),
        rest('TXT', dns.resolveTxt(query)),
        rest('CNAME', dns.resolveCname(query)),
        rest('CAA', dns.resolveCaa(query)),
        rest('SOA', dns.resolveSoa(query)),
        rest('DMARC', dns.resolveTxt(`_dmarc.${query}`)),
      ]);
      const soa = start?.nsname ? start : null;
      if (!a.length && !aaaa.length && !mx.length && !ns.length && !soa) {
        if (silent.length) throw new Error(`No answer about these records: ${silent.join(', ')}`);
        return null;
      }
      const txts = txt.map((t) => t.join(''));
      const verifications = txts.filter((t) => /verification|verify|site-verification|_domainkey|MS=|atlassian|docusign|facebook-domain|apple-domain|stripe/i.test(t)).map((t) => t.split(/[=:]/)[0]);
      return {
        extra: {
          A: a.join(', ') || undefined,
          AAAA: aaaa.join(', ') || undefined,
          MX: mx.sort((x, y) => x.priority - y.priority).map((m) => m.exchange).join(', ') || undefined,
          NS: ns.join(', ') || undefined,
          CNAME: cname.join(', ') || undefined,
          SPF: txts.find((t) => /^v=spf1/i.test(t)),
          DMARC: dmarc.map((t) => t.join('')).find((t) => /^v=DMARC1/i.test(t)),
          CAA: caa.map((c) => `${c.critical ? '!' : ''}${Object.entries(c).filter(([k]) => k !== 'critical' && k !== 'type').map(([k, v]) => `${k} ${v}`).join(' ')}`).join(', ') || undefined,
          'SOA contact': soa?.hostmaster,
          'Service verifications': unique(verifications).join(', ') || undefined,
          'TXT records': silent.includes('TXT') ? undefined : txts.length,
          'No answer about': silent.join(', ') || undefined,
        },
        derive: a[0] ? [{ type: 'ip', value: a[0], reason: 'domainIp', from: `IP address of ${query}` }] : [],
        pivots: a.slice(0, 3).map((ip) => ({ type: 'ip', value: ip, label: 'A record' })),
        raw: { a, aaaa, mx, ns, txt: txts, cname, caa, soa },
      };
    },
  },
  {
    id: 'rdap-domain',
    name: 'Domain registration (RDAP)',
    category: 'Registration',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'mozilla.org' },
    async run({ query, http }) {
      // Registration data lives at the registrable domain, so try the full name, then that.
      const candidates = unique([query, registrable(query)]);
      let d = null;
      let used;
      for (const c of candidates) {
        d = await domainRegistration(c, http);
        if (d) {
          used = c;
          break;
        }
      }
      if (!d) return null;
      const ev = rdapEvents(d.events);
      const registrar = findEntity(d.entities, 'registrar');
      const registrant = findEntity(d.entities, 'registrant');
      const abuse = findEntity(registrar?.entities || d.entities, 'abuse');
      const regOrg = cardField(registrant, 'org') || cardField(registrant, 'fn');
      return {
        name: regOrg && !/redacted|privacy|withheld|not disclosed/i.test(regOrg) ? regOrg : undefined,
        location: [cardField(registrant, 'adr')].filter((x) => x && !/redacted/i.test(x)).join('') || undefined,
        creation_date: iso(ev.registered),
        last_seen: undefined,
        profile_url: `https://client.rdap.org/?type=domain&object=${enc(used)}`,
        extra: {
          Domain: used,
          Registrar: cardField(registrar, 'fn'),
          'Registrar abuse email': cardField(abuse, 'email'),
          Registrant: regOrg,
          'Registrant country': registrant?.vcardArray?.[1]?.find((x) => x[0] === 'adr')?.[1]?.cc,
          Registered: iso(ev.registered),
          Expires: iso(ev.expires),
          Updated: iso(ev.changed),
          Status: (d.status || []).join(', ') || undefined,
          Nameservers: (d.nameservers || []).map((n) => n.ldhName?.toLowerCase().replace(/\.$/, '')).join(', ') || undefined,
          DNSSEC: d.secureDNS?.delegationSigned,
        },
        tags: [(d.status || []).some((s) => /hold|redemption|pending delete/i.test(s)) && 'At risk', d.secureDNS?.delegationSigned && 'DNSSEC'],
        pivots: [cardField(registrant, 'email') && !/redacted|privacy/i.test(cardField(registrant, 'email')) && { type: 'email', value: cardField(registrant, 'email'), label: 'Registrant email' }],
        events: [ev.registered && { date: ev.registered, title: `${used} registered` }, ev.changed && { date: ev.changed, title: `${used} registration updated` }, ev.expires && new Date(ev.expires) < new Date() && { date: ev.expires, title: `${used} registration expired` }],
        raw: { handle: d.handle, ldhName: d.ldhName, status: d.status, events: d.events, nameservers: (d.nameservers || []).map((n) => n.ldhName) },
      };
    },
  },
  {
    id: 'website',
    name: 'Website',
    category: 'Web',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'example.com' },
    async run({ query, http }) {
      let r;
      try {
        r = await fetchPublic(`https://${query}/`, { signal: http.signal, browser: true, timeout: 15000, maxBytes: 2_000_000 });
      } catch (err) {
        if (/private|local/i.test(err.message)) throw err;
        r = await fetchPublic(`http://${query}/`, { signal: http.signal, browser: true, timeout: 12000, maxBytes: 2_000_000 });
      }
      const html = r.text || '';
      const h = (k) => r.headers.get(k) || undefined;
      const hrefs = [...html.matchAll(/href=["']([^"'#]+)["']/gi)].map((m) => m[1]);
      // A social network's own pages link to itself; those links are not profiles of the site.
      const own = registrable(new URL(r.url).hostname);
      const socials = unique(hrefs.filter((u) => socialPivot(u) && URL.canParse(u) && registrable(new URL(u).hostname) !== own)).slice(0, 20);
      const emails = findEmails(html.replace(/&#64;|&#x40;|\[at\]|\(at\)/gi, '@')).slice(0, 10);
      const phones = unique(hrefs.filter((u) => /^tel:/i.test(u)).map((u) => decodeURIComponent(u.slice(4)).trim())).slice(0, 5);
      const tech = unique(TECH.filter(([re]) => re.test(html)).map(([, n]) => n));
      const generator = metaContent(html, 'generator');
      return {
        name: metaContent(html, 'og:site_name') || htmlTitle(html),
        bio: metaContent(html, 'description') || metaContent(html, 'og:description'),
        picture_url: metaContent(html, 'og:image') ? new URL(metaContent(html, 'og:image'), r.url).toString() : undefined,
        profile_url: r.url,
        language: html.match(/<html[^>]*\blang=["']([\w-]+)["']/i)?.[1],
        extra: {
          'HTTP status': r.status,
          'Final URL': r.url,
          Title: htmlTitle(html),
          Server: h('server'),
          'Powered by': h('x-powered-by'),
          Generator: generator,
          Technologies: unique([generator, ...tech]).join(', ') || undefined,
          HSTS: Boolean(h('strict-transport-security')),
          'Content-Security-Policy': Boolean(h('content-security-policy')),
          'Emails on page': emails.join(', ') || undefined,
          'Phone numbers on page': phones.join(', ') || undefined,
          'Social profiles linked': socials.length || undefined,
        },
        tags: tech.slice(0, 6),
        links: socials.map((u) => ({ label: u.replace(/^https?:\/\/(www\.)?/, ''), url: u })),
        pivots: [...socials.map(socialPivot).filter(Boolean), ...emails.map((e) => ({ type: 'email', value: e, label: 'Email on website' })), ...phones.map((p) => ({ type: 'phone', value: p, label: 'Phone on website' }))],
        raw: { status: r.status, url: r.url, headers: Object.fromEntries(r.headers), title: htmlTitle(html) },
      };
    },
  },
  {
    id: 'security-txt',
    name: 'security.txt',
    category: 'Web',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'google.com' },
    async run({ query, http }) {
      const r = await fetchPublic(`https://${query}/.well-known/security.txt`, { signal: http.signal, timeout: 10000, maxBytes: 100_000 });
      if (r.status === 404 || r.status === 410) return null;
      if (r.status !== 200) throw new HttpError(r.status, describeStatus(r));
      assertAnswer(r);
      // Many websites answer every address with a page.
      if (!/^\s*(contact|expires|policy|encryption)\s*:/im.test(r.text) || /<html/i.test(r.text)) return null;
      const field = (k) => [...r.text.matchAll(new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, 'gim'))].map((m) => m[1].trim());
      const contacts = field('Contact');
      const emails = contacts.filter((c) => /^mailto:/i.test(c)).map((c) => c.slice(7));
      return {
        email: emails.join(', ') || undefined,
        profile_url: r.url,
        extra: { Contact: contacts.join(', '), Policy: field('Policy').join(', ') || undefined, 'Hiring page': field('Hiring').join(', ') || undefined, Expires: field('Expires')[0], Encryption: field('Encryption').join(', ') || undefined },
        links: [...contacts, ...field('Policy')].filter((c) => /^https?:/i.test(c)).map((u) => ({ label: u, url: u })),
        raw: { text: r.text.slice(0, 3000) },
      };
    },
  },
  {
    id: 'tls-certificate',
    name: 'TLS certificate',
    category: 'Infrastructure',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'mozilla.org' },
    async run({ query }) {
      await assertPublicUrl(`https://${query}/`);
      const cert = await new Promise((resolve, reject) => {
        const sock = tls.connect({ host: query, port: 443, servername: query, rejectUnauthorized: false, timeout: 10000 }, () => {
          const c = sock.getPeerCertificate(false);
          const authorized = sock.authorized;
          const err = sock.authorizationError;
          sock.end();
          resolve({ c, authorized, err });
        });
        sock.on('timeout', () => {
          sock.destroy();
          reject(new Error('TLS connection timed out'));
        });
        sock.on('error', (e) => reject(new Error(`TLS connection failed: ${e.code || e.message}`)));
      });
      const { c } = cert;
      if (!c || !c.subject) return null;
      const sans = (c.subjectaltname || '')
        .split(/,\s*/)
        .filter((s) => s.startsWith('DNS:'))
        .map((s) => s.slice(4).toLowerCase());
      const related = unique(sans.map((s) => s.replace(/^\*\./, '')).filter((s) => s !== query && !s.endsWith(`.${query}`))).slice(0, 15);
      return {
        name: c.subject?.O,
        extra: {
          'Issued to': c.subject?.CN,
          Organization: c.subject?.O,
          Issuer: [c.issuer?.O, c.issuer?.CN].filter(Boolean).join(' - '),
          'Valid from': iso(c.valid_from),
          'Valid until': iso(c.valid_to),
          Trusted: cert.authorized,
          'Trust error': cert.err ? String(cert.err) : undefined,
          'Names on certificate': sans.length,
          'Other domains on certificate': related.join(', ') || undefined,
          'SHA-256 fingerprint': c.fingerprint256,
        },
        tags: [cert.authorized ? 'Trusted' : 'Not trusted', c.issuer?.O],
        pivots: related.slice(0, 8).map((d) => ({ type: 'domain', value: d, label: 'Shares a certificate' })),
        events: [{ date: c.valid_from, title: 'Current TLS certificate issued' }],
        raw: { subject: c.subject, issuer: c.issuer, valid_from: c.valid_from, valid_to: c.valid_to, sans: sans.slice(0, 100), serial: c.serialNumber },
      };
    },
  },
  {
    id: 'crtsh',
    name: 'Certificate transparency',
    category: 'Infrastructure',
    kind: 'analysis',
    types: ['domain'],
    timeout: 30000,
    test: { positive: 'mozilla.org' },
    async run({ query, http }) {
      const limits = { timeout: 14000, cacheTtl: 3600e3, maxBytes: 20_000_000, needs: Array };
      let source = 'crt.sh';
      let unread = false;
      let all = await http.search(`https://crt.sh/?q=${enc(`%.${query}`)}&output=json`, limits).catch(() => ((unread = true), []));
      // crt.sh is often overloaded, so only believe "no certificates" if the second source agrees.
      if (!all.length) {
        source = 'Cert Spotter';
        const list = await http.search(`https://api.certspotter.com/v1/issuances?domain=${enc(query)}&include_subdomains=true&expand=dns_names&expand=issuer`, limits);
        all = list.map((c) => ({ name_value: (c.dns_names || []).join('\n'), not_before: c.not_before, issuer_name: c.issuer?.name }));
      }
      if (!all.length && unread) throw new Error('crt.sh did not answer, and Cert Spotter knows no current certificate');
      if (!all.length) return null;
      const names = unique(
        all
          .flatMap((r) => String(r.name_value || '').split('\n'))
          .map((n) => n.trim().toLowerCase().replace(/^\*\./, ''))
          .filter((n) => (n === query || n.endsWith(`.${query}`)) && /^[a-z0-9._-]+$/.test(n)),
      ).sort();
      const dates = all.map((r) => r.not_before).filter(Boolean).sort();
      const issuers = unique(all.map((r) => (String(r.issuer_name).match(/O=([^,]+)/) || [])[1]?.replace(/"/g, ''))).slice(0, 6);
      return {
        profile_url: `https://crt.sh/?q=${enc(`%.${query}`)}`,
        extra: { Source: source === 'crt.sh' ? 'crt.sh (all logged certificates)' : 'Cert Spotter (current certificates; crt.sh had no answer)', Certificates: all.length, Subdomains: names.length, 'Subdomain list': names.slice(0, 60).join(', '), Issuers: issuers.join(', ') || undefined, 'First certificate': iso(dates[0]), 'Latest certificate': iso(dates[dates.length - 1]) },
        events: [source === 'crt.sh' && dates[0] && { date: dates[0], title: `First TLS certificate issued for ${query}` }],
        pivots: names.filter((n) => n !== query).slice(0, 12).map((n) => ({ type: 'domain', value: n, label: 'Subdomain' })),
        raw: { subdomains: names.slice(0, 500), certificates: all.length },
      };
    },
  },
  {
    id: 'wayback',
    name: 'Wayback Machine',
    category: 'Archives',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'mozilla.org' },
    async run({ query, http }) {
      const base = `https://web.archive.org/cdx/search/cdx?url=${enc(query)}&output=json&fl=timestamp,original,statuscode`;
      const [first, last] = await Promise.all([http.search(`${base}&limit=1`, { needs: Array, timeout: 25000 }), http.search(`${base}&limit=-1`, { needs: Array, timeout: 25000 }).catch(() => null)]);
      if (!Array.isArray(first) || first.length < 2) return null;
      const ts = (row) => row && `${row[0].slice(0, 4)}-${row[0].slice(4, 6)}-${row[0].slice(6, 8)}T${row[0].slice(8, 10) || '00'}:${row[0].slice(10, 12) || '00'}:00Z`;
      const f = ts(first[1]);
      const l = Array.isArray(last) && last.length > 1 ? ts(last[last.length - 1]) : undefined;
      return {
        profile_url: `https://web.archive.org/web/*/${query}`,
        extra: { 'First archived': iso(f), 'Last archived': iso(l), 'First archived URL': first[1][1] },
        links: [
          { label: 'Oldest snapshot', url: `https://web.archive.org/web/${first[1][0]}/${first[1][1]}` },
          { label: 'All snapshots', url: `https://web.archive.org/web/*/${query}/*` },
        ],
        events: [f && { date: f, title: `${query} first archived by the Wayback Machine` }],
        raw: { first: first[1], last: Array.isArray(last) ? last[last.length - 1] : null },
      };
    },
  },
  {
    id: 'urlscan',
    name: 'urlscan.io',
    category: 'Web',
    kind: 'analysis',
    types: ['domain'],
    test: { positive: 'mozilla.org' },
    async run({ query, http, env }) {
      const headers = env.URLSCAN_API_KEY ? { 'api-key': env.URLSCAN_API_KEY } : {};
      const r = await http.search(`https://urlscan.io/api/v1/search/?q=${enc(`domain:${query}`)}&size=20`, { needs: 'results', headers });
      const rows = r?.results || [];
      if (!rows.length) return null;
      const ips = unique(rows.map((x) => x.page?.ip)).slice(0, 6);
      const latest = rows[0];
      return {
        picture_url: latest?.screenshot,
        profile_url: `https://urlscan.io/search/#${enc(`domain:${query}`)}`,
        last_seen: iso(latest?.task?.time),
        extra: { Scans: r.total, 'Hosting IPs seen': ips.join(', ') || undefined, Countries: unique(rows.map((x) => x.page?.country)).join(', ') || undefined, Servers: unique(rows.map((x) => x.page?.server)).slice(0, 4).join(', ') || undefined, 'Latest page title': stripHtml(latest?.page?.title) },
        links: rows.slice(0, 8).map((x) => ({ label: `${(x.task?.time || '').slice(0, 10)} ${x.page?.url || x.task?.url}`, url: x.result?.replace('/api/v1/result/', '/result/') })),
        pivots: ips.map((ip) => ({ type: 'ip', value: ip, label: 'Seen hosting the site' })),
        raw: rows.slice(0, 10).map((x) => ({ time: x.task?.time, url: x.page?.url, ip: x.page?.ip, country: x.page?.country, server: x.page?.server, asnname: x.page?.asnname })),
      };
    },
  },
];
