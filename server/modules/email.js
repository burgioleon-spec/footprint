// Email lookups. Only public directories and lookup APIs designed for this
// (Gravatar, PGP keyservers, public profile APIs, breach-notification services).
import { Buffer } from 'node:buffer';
import * as dns from '../dns.js';
import { createHash } from 'node:crypto';
import { enc, iso, md5, unique, NEG_USERNAME, linksToPivots, unreadable } from './util.js';

const FREE_PROVIDERS = new Set(
  (
    'gmail.com googlemail.com outlook.com outlook.fr outlook.de hotmail.com hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es live.com live.co.uk live.fr msn.com ' +
    'yahoo.com yahoo.co.uk yahoo.fr yahoo.de yahoo.it yahoo.es yahoo.co.jp yahoo.com.br yahoo.ca yahoo.com.au ymail.com rocketmail.com aol.com aim.com ' +
    'icloud.com me.com mac.com proton.me protonmail.com protonmail.ch pm.me tutanota.com tutanota.de tuta.io tutamail.com tuta.com gmx.com gmx.de gmx.net gmx.at gmx.ch ' +
    'web.de mail.com email.com yandex.com yandex.ru ya.ru mail.ru inbox.ru list.ru bk.ru zoho.com zohomail.com fastmail.com fastmail.fm hey.com qq.com 163.com 126.com ' +
    'sina.com naver.com daum.net hanmail.net libero.it virgilio.it orange.fr free.fr laposte.net sfr.fr wanadoo.fr t-online.de freenet.de seznam.cz wp.pl o2.pl interia.pl ' +
    'onet.pl rediffmail.com btinternet.com sky.com virginmedia.com comcast.net verizon.net att.net sbcglobal.net cox.net charter.net earthlink.net bigpond.com ' +
    'optusnet.com.au shaw.ca rogers.com sympatico.ca uol.com.br bol.com.br terra.com.br hushmail.com mailfence.com posteo.de posteo.net mailbox.org disroot.org riseup.net ' +
    'inbox.com mail.ee abv.bg ukr.net i.ua rambler.ru'
  ).split(/\s+/),
);

const DISPOSABLE = new Set(
  (
    'mailinator.com guerrillamail.com guerrillamail.net guerrillamail.org guerrillamailblock.com sharklasers.com grr.la pokemail.net spam4.me 10minutemail.com 10minutemail.net ' +
    'tempmail.com temp-mail.org temp-mail.io tempmail.net tempmail.dev throwawaymail.com yopmail.com yopmail.fr yopmail.net trashmail.com trashmail.de trashmail.net getnada.com ' +
    'nada.email dispostable.com maildrop.cc mailnesia.com mintemail.com mohmal.com emailondeck.com fakeinbox.com fakemail.net mailcatch.com spambox.us mytemp.email tempr.email ' +
    'discard.email burnermail.io tempinbox.com moakt.com getairmail.com mailpoof.com inboxkitten.com harakirimail.com mailsac.com mvrht.com tmpmail.org tmpmail.net emltmp.com ' +
    'tmail.ws 1secmail.com 1secmail.org 1secmail.net mail.tm mailto.plus fexpost.com fexbox.org dropmail.me linshiyouxiang.net crazymailing.com'
  ).split(/\s+/),
);

const RELAYS = {
  'duck.com': 'DuckDuckGo Email Protection',
  'mozmail.com': 'Firefox Relay',
  'privaterelay.appleid.com': 'Apple Hide My Email',
  'simplelogin.com': 'SimpleLogin',
  'slmail.me': 'SimpleLogin',
  'aleeas.com': 'SimpleLogin',
  'anonaddy.me': 'addy.io',
  'anonaddy.com': 'addy.io',
  'addy.io': 'addy.io',
  '33mail.com': '33mail',
  'passmail.net': 'Proton Pass alias',
  'passinbox.com': 'Proton Pass alias',
};

const ROLE = new Set('admin administrator info contact support sales hello help office team billing abuse postmaster hostmaster webmaster noreply no-reply security privacy legal marketing press media jobs careers hr accounts enquiries inquiries service feedback news newsletter root it ceo'.split(' '));

const MX_PROVIDERS = [
  [/google\.com$|googlemail\.com$/i, 'Google Workspace / Gmail'],
  [/protection\.outlook\.com$|outlook\.com$|hotmail\.com$/i, 'Microsoft 365 / Outlook'],
  [/protonmail\.ch$|proton\.me$/i, 'Proton Mail'],
  [/zoho\.(com|eu|in)$/i, 'Zoho Mail'],
  [/mimecast\.com$/i, 'Mimecast'],
  [/pphosted\.com$/i, 'Proofpoint'],
  [/messagelabs\.com$/i, 'Broadcom Email Security'],
  [/secureserver\.net$/i, 'GoDaddy'],
  [/emailsrvr\.com$/i, 'Rackspace'],
  [/yandex\.(net|ru)$/i, 'Yandex Mail'],
  [/messagingengine\.com$/i, 'Fastmail'],
  [/icloud\.com$|me\.com$/i, 'Apple iCloud Mail'],
  [/yahoodns\.net$/i, 'Yahoo Mail'],
  [/mail\.ru$/i, 'Mail.ru'],
  [/ovh\.net$/i, 'OVHcloud'],
  [/ionos\.|1and1\./i, 'IONOS'],
  [/tutanota\.de$/i, 'Tuta'],
  [/mailgun\.org$/i, 'Mailgun'],
  [/amazonaws\.com$/i, 'Amazon SES / WorkMail'],
  [/barracudanetworks\.com$/i, 'Barracuda'],
  [/qq\.com$/i, 'Tencent QQ Mail'],
];

const githubHeaders = (env) => ({
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
});

// ---- minimal OpenPGP packet reader: public key creation time, fingerprint and user IDs
function parseArmoredKey(armored) {
  const body = armored
    .replace(/-----BEGIN PGP PUBLIC KEY BLOCK-----/, '')
    .replace(/-----END PGP PUBLIC KEY BLOCK-----[\s\S]*$/, '')
    .split(/\r?\n/)
    .filter((l) => l && !/^[A-Za-z-]+: /.test(l) && !l.startsWith('='))
    .join('');
  const buf = Buffer.from(body, 'base64');
  const out = { uids: [], created: undefined, fingerprint: undefined, algo: undefined };
  let i = 0;
  while (i < buf.length) {
    const h = buf[i];
    if (!(h & 0x80)) break;
    let tag;
    let len;
    if (h & 0x40) {
      tag = h & 0x3f;
      const o1 = buf[i + 1];
      if (o1 < 192) {
        len = o1;
        i += 2;
      } else if (o1 < 224) {
        len = ((o1 - 192) << 8) + buf[i + 2] + 192;
        i += 3;
      } else if (o1 === 255) {
        len = buf.readUInt32BE(i + 2);
        i += 6;
      } else break;
    } else {
      tag = (h >> 2) & 0x0f;
      const lt = h & 3;
      if (lt === 0) {
        len = buf[i + 1];
        i += 2;
      } else if (lt === 1) {
        len = buf.readUInt16BE(i + 1);
        i += 3;
      } else if (lt === 2) {
        len = buf.readUInt32BE(i + 1);
        i += 5;
      } else break;
    }
    const pkt = buf.subarray(i, i + len);
    if (tag === 6 && !out.created && pkt[0] === 4) {
      out.created = new Date(pkt.readUInt32BE(1) * 1000).toISOString();
      out.algo = { 1: 'RSA', 17: 'DSA', 18: 'ECDH', 19: 'ECDSA', 22: 'EdDSA' }[pkt[5]] || `algo ${pkt[5]}`;
      const head = Buffer.from([0x99, (len >> 8) & 0xff, len & 0xff]);
      out.fingerprint = createHash('sha1').update(Buffer.concat([head, pkt])).digest('hex').toUpperCase();
    }
    if (tag === 13) out.uids.push(pkt.toString('utf8'));
    i += len;
  }
  return out;
}

function parseUid(uid) {
  const m = uid.match(/^(.*?)\s*(?:\((.*?)\))?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim() || undefined, comment: m[2], email: m[3].toLowerCase() } : { name: uid.trim() };
}

export default [
  {
    id: 'email-check',
    name: 'Email address',
    category: 'Email',
    kind: 'analysis',
    types: ['email'],
    test: { positive: 'postmaster@mozilla.org' },
    async run({ query, meta, http }) {
      const domain = meta?.domain || query.split('@').pop();
      const local = meta?.local || query.split('@')[0];
      const silent = [];
      const [mx, txt, dmarc, openList] = await Promise.all([
        dns.resolveMx(domain),
        dns.resolveTxt(domain).catch(() => (silent.push('SPF'), [])),
        dns.resolveTxt(`_dmarc.${domain}`).catch(() => (silent.push('DMARC'), [])),
        DISPOSABLE.has(domain) || FREE_PROVIDERS.has(domain) ? null : http.json(`https://open.kickbox.com/v1/disposable/${enc(domain)}`, { timeout: 6000, cacheTtl: 24 * 3600e3 }).catch(() => null),
      ]);
      const mxHosts = mx.sort((a, b) => a.priority - b.priority).map((m) => m.exchange.toLowerCase());
      const spf = txt.map((t) => t.join('')).find((t) => /^v=spf1/i.test(t));
      const dmarcRec = dmarc.map((t) => t.join('')).find((t) => /^v=DMARC1/i.test(t));
      const policy = dmarcRec?.match(/;\s*p=(\w+)/i)?.[1];
      const provider = MX_PROVIDERS.find(([re]) => mxHosts.some((h) => re.test(h)))?.[1];
      const relay = RELAYS[domain];
      const kind = DISPOSABLE.has(domain) || openList?.disposable ? 'Disposable' : relay ? 'Privacy alias' : FREE_PROVIDERS.has(domain) ? 'Free provider' : 'Custom domain';
      const role = ROLE.has(local.split('+')[0].toLowerCase());
      return {
        email: query,
        extra: {
          Domain: domain,
          'Address type': kind,
          'Alias service': relay,
          'Mail host': provider,
          'Accepts mail (MX)': mxHosts.length > 0,
          'MX records': mxHosts.slice(0, 5).join(', ') || undefined,
          SPF: spf,
          'DMARC policy': policy,
          'No answer about': silent.join(', ') || undefined,
          'Role account': role,
          'Sub-addressing': local.includes('+') ? local.split('+')[1] : undefined,
        },
        tags: [kind, provider, role && 'Role account', !mxHosts.length && 'No MX records'],
        pivots: [
          kind === 'Custom domain' && { type: 'domain', value: domain, label: 'Email domain' },
          local.includes('+') && { type: 'email', value: `${local.split('+')[0]}@${domain}`, label: 'Without sub-address' },
        ],
        raw: { domain, mx, spf, dmarc: dmarcRec },
      };
    },
  },
  {
    id: 'gravatar',
    name: 'Gravatar',
    category: 'Identity',
    types: ['email', 'username'],
    test: { positive: 'beau', negative: NEG_USERNAME, type: 'username' },
    async run({ query, type, http }) {
      const key = type === 'email' ? md5(query.trim().toLowerCase()) : query;
      if (type !== 'email' && !/^[\w.-]{2,40}$/.test(key)) return null;
      const r = await http.json(`https://en.gravatar.com/${enc(key)}.json`, { needs: 'entry', notFound: [404, 400] });
      const e = r?.entry?.[0];
      if (!e) return null;
      const accounts = e.accounts || [];
      const links = [
        ...accounts.map((a) => ({ label: `${a.name || a.shortname}: ${a.display || a.username || a.url}`, url: a.url })),
        ...(e.urls || []).map((u) => ({ label: u.title || u.value, url: u.value })),
      ];
      return {
        id: e.id,
        username: e.preferredUsername,
        name: e.displayName || e.name?.formatted,
        first_name: e.name?.givenName,
        last_name: e.name?.familyName,
        bio: e.aboutMe,
        location: e.currentLocation,
        picture_url: e.thumbnailUrl ? `${e.thumbnailUrl.split('?')[0]}?s=400` : undefined,
        profile_url: e.profileUrl,
        website: e.urls?.[0]?.value,
        email: type === 'email' ? query : undefined,
        extra: { 'Job title': e.job_title, Company: e.company, Pronouns: e.pronouns, 'Linked accounts': accounts.length || undefined, 'Email hash': e.hash },
        tags: accounts.map((a) => a.name || a.shortname),
        links,
        pivots: [...accounts.filter((a) => a.username).map((a) => ({ type: 'username', value: a.username, label: a.name || a.shortname })), ...linksToPivots(links)],
        raw: e,
      };
    },
  },
  {
    id: 'duolingo',
    name: 'Duolingo',
    category: 'Education',
    types: ['email', 'username'],
    test: { positive: 'luis', negative: NEG_USERNAME, type: 'username' },
    async run({ query, type, http }) {
      if (type === 'username' && !/^[\w.-]{2,40}$/.test(query)) return null;
      const param = type === 'email' ? `email=${enc(query)}` : `username=${enc(query)}`;
      const r = await http.json(`https://www.duolingo.com/2017-06-30/users?${param}`, { needs: 'users', browser: true, notFound: [400] });
      const d = r?.users?.[0];
      if (!d) return null;
      const pic = d.picture ? `${d.picture.startsWith('//') ? 'https:' : ''}${d.picture}/xlarge` : undefined;
      const courses = (d.courses || []).filter((c) => c.xp > 0 || (d.courses || []).length <= 3);
      return {
        id: d.id,
        username: d.username,
        name: d.name,
        bio: d.bio,
        location: d.location || d.profileCountry,
        picture_url: pic && !/default_\d/.test(pic) ? pic : undefined,
        profile_url: `https://www.duolingo.com/profile/${d.username}`,
        creation_date: iso(d.creationDate),
        premium: d.hasPlus,
        extra: {
          'Total XP': d.totalXp,
          Streak: d.streak,
          Courses: courses.map((c) => `${c.title}${c.xp ? ` (${c.xp} XP)` : ''}`).join(', ') || undefined,
          'Interface language': d.fromLanguage,
          'Has phone number': d.hasPhoneNumber,
          'Email verified': d.emailVerified,
          'Facebook linked': d.hasFacebookId,
          'Google linked': d.hasGoogleId,
        },
        tags: courses.slice(0, 4).map((c) => `Learning ${c.title}`),
        raw: { id: d.id, username: d.username, name: d.name, creationDate: d.creationDate, totalXp: d.totalXp, streak: d.streak, courses: d.courses, hasPlus: d.hasPlus },
      };
    },
  },
  {
    id: 'github-email',
    name: 'GitHub',
    category: 'Development',
    types: ['email'],
    test: { positive: 'octocat@github.com', negative: 'no-such-mailbox-qzxv8k2m9wplt@example.com' },
    async run({ query, http, env }) {
      const headers = githubHeaders(env);
      const r = await http.json(`https://api.github.com/search/users?q=${enc(`${query} in:email`)}&per_page=5`, { needs: 'items', headers, notFound: [422] });
      const accounts = new Map((r?.items || []).map((i) => [i.login, i]));
      const commitAuthors = new Map();
      let unread = r?.incomplete_results ? new Error('GitHub did not finish the search') : undefined;
      if (env.GITHUB_TOKEN) {
        const c = await http
          .json(`https://api.github.com/search/commits?q=${enc(`author-email:${query}`)}&per_page=30&sort=author-date`, { needs: 'items', headers, notFound: [404, 422] })
          .catch((err) => void (unread = err));
        for (const it of c?.items || []) {
          if (it.author?.login && !accounts.has(it.author.login)) accounts.set(it.author.login, it.author);
          const key = it.author?.login || `name:${it.commit?.author?.name}`;
          const prev = commitAuthors.get(key) || { login: it.author?.login, name: it.commit?.author?.name, count: 0, last: undefined, first: undefined, repos: new Set(), url: it.html_url };
          prev.count++;
          const date = it.commit?.author?.date;
          if (date && (!prev.last || date > prev.last)) prev.last = date;
          if (date && (!prev.first || date < prev.first)) prev.first = date;
          if (it.repository?.full_name) prev.repos.add(it.repository.full_name);
          commitAuthors.set(key, prev);
        }
      }
      const profiles = [];
      for (const [login, account] of [...accounts].slice(0, 4)) {
        const commits = [...commitAuthors.values()].find((a) => a.login === login);
        const u = await http.json(`https://api.github.com/users/${enc(login)}`, { needs: 'login', headers }).catch((err) => void (unread = err));
        if (u === undefined) {
          profiles.push({ id: account.id, username: login, picture_url: account.avatar_url, profile_url: account.html_url, email: query, extra: { 'Matched by': commits ? `Commits authored with this email (${commits.count})` : 'GitHub search for this email', Note: 'The rest of the profile could not be loaded' }, raw: account });
          continue;
        }
        if (!u) continue;
        profiles.push({
          id: u.id,
          username: u.login,
          name: u.name,
          picture_url: u.avatar_url,
          profile_url: u.html_url,
          bio: u.bio,
          location: u.location,
          website: u.blog,
          email: u.email || query,
          followers: u.followers,
          following: u.following,
          creation_date: iso(u.created_at),
          last_seen: iso(commits?.last),
          extra: { Company: u.company, 'Public repos': u.public_repos, 'Matched by': commits ? `Commits authored with this email (${commits.count})` : 'Public profile email', Repositories: commits ? [...commits.repos].slice(0, 8).join(', ') : undefined },
          tags: [commits ? 'Commit author' : 'Public email'],
          raw: u,
        });
      }
      for (const a of commitAuthors.values()) {
        if (a.login) continue;
        profiles.push({
          name: a.name,
          email: query,
          profile_url: a.url,
          last_seen: iso(a.last),
          extra: { 'Matched by': `Commits authored with this email (${a.count}), not linked to an account`, Repositories: [...a.repos].slice(0, 8).join(', ') },
          tags: ['Commit author'],
        });
      }
      if (!profiles.length && unread) throw unread;
      return profiles.length ? profiles : null;
    },
  },
  {
    id: 'pgp-ubuntu',
    name: 'PGP keyserver (Ubuntu)',
    category: 'Encryption',
    types: ['email'],
    test: { positive: 'torbrowser@torproject.org' },
    async run({ query, http }) {
      const r = await http.text(`https://keyserver.ubuntu.com/pks/lookup?search=${enc(query)}&op=index&options=mr&exact=on`, { notFound: [404] });
      if (!r) return null;
      if (!/^pub:/m.test(r.text)) throw unreadable();
      const keys = [];
      let cur = null;
      for (const line of r.text.split(/\r?\n/)) {
        const f = line.split(':');
        if (f[0] === 'pub') {
          cur = { keyid: f[1], algo: f[2], bits: f[3], created: f[4] ? Number(f[4]) : undefined, expires: f[5] ? Number(f[5]) : undefined, flags: f[6] || '', uids: [] };
          keys.push(cur);
        } else if (f[0] === 'uid' && cur) {
          cur.uids.push(decodeURIComponent(f[1]));
        }
      }
      if (!keys.length) return null;
      return keys.slice(0, 6).map((k) => {
        const uids = k.uids.map(parseUid);
        const main = uids.find((u) => u.email === query) || uids[0] || {};
        const others = unique(uids.map((u) => u.email).filter((e) => e && e !== query));
        return {
          id: k.keyid,
          name: main.name,
          email: query,
          creation_date: iso(k.created),
          profile_url: `https://keyserver.ubuntu.com/pks/lookup?search=0x${k.keyid}&op=index`,
          extra: { 'Key ID': k.keyid, 'Key size': k.bits ? Number(k.bits) : undefined, Expires: k.expires ? iso(k.expires) : undefined, Revoked: k.flags.includes('r') || undefined, Expired: k.flags.includes('e') || undefined, 'User IDs': k.uids.join(' | '), Note: 'Anyone can upload a key with any address, so this does not prove who owns the email.' },
          tags: [k.flags.includes('r') && 'Revoked', k.flags.includes('e') && 'Expired'],
          pivots: [...others.map((e) => ({ type: 'email', value: e, label: 'Other address on the same key' })), ...unique(uids.map((u) => u.name)).map((n) => n.includes(' ') && { type: 'name', value: n, label: 'Name on key' })],
          events: [k.created && { date: iso(k.created), title: `PGP key ${k.keyid.slice(-8)} created` }],
          raw: k,
        };
      });
    },
  },
  {
    id: 'pgp-openpgp',
    name: 'keys.openpgp.org',
    category: 'Encryption',
    types: ['email'],
    test: { positive: 'torbrowser@torproject.org' },
    async run({ query, http }) {
      const r = await http.text(`https://keys.openpgp.org/vks/v1/by-email/${enc(query)}`, { notFound: [404] });
      if (!r) return null;
      if (!/BEGIN PGP PUBLIC KEY BLOCK/.test(r.text)) throw unreadable();
      const k = parseArmoredKey(r.text);
      const uids = k.uids.map(parseUid);
      const main = uids.find((u) => u.email === query) || uids[0] || {};
      return {
        id: k.fingerprint,
        name: main.name,
        email: query,
        creation_date: k.created,
        profile_url: `https://keys.openpgp.org/search?q=${enc(query)}`,
        extra: { Fingerprint: k.fingerprint, Algorithm: k.algo, 'Verified user IDs': k.uids.join(' | ') || undefined },
        tags: ['Email verified by keyserver'],
        pivots: unique(uids.map((u) => u.name)).filter((n) => n && n.includes(' ')).map((n) => ({ type: 'name', value: n, label: 'Name on key' })),
        events: [k.created && { date: k.created, title: 'PGP key created (keys.openpgp.org)' }],
        raw: { fingerprint: k.fingerprint, created: k.created, uids: k.uids },
      };
    },
  },
  {
    id: 'xposedornot',
    name: 'XposedOrNot',
    category: 'Breaches',
    kind: 'analysis',
    types: ['email'],
    test: { negative: 'no-such-mailbox-qzxv8k2m9wplt@example.com' },
    async run({ query, http }) {
      const r = await http.json(`https://api.xposedornot.com/v1/check-email/${enc(query)}`, { notFound: [404] });
      if (!r || /not found/i.test(r.Error)) return null;
      if (!Array.isArray(r.breaches)) throw unreadable();
      const names = r.breaches.flat().filter(Boolean);
      if (!names.length) return null;
      const all = await http.json('https://api.xposedornot.com/v1/breaches', { cacheTtl: 6 * 3600e3, shared: true }).catch(() => null);
      const byId = new Map((all?.exposedBreaches || []).map((b) => [b.breachID, b]));
      const details = names.map((n) => byId.get(n) || { breachID: n });
      return {
        email: query,
        breach: true,
        extra: { Breaches: names.length, 'Breach names': names.join(', '), 'Exposed data': unique(details.flatMap((d) => String(d.exposedData || '').split(/[;,]/).map((s) => s.trim()))).join(', ') || undefined },
        tags: names.slice(0, 12),
        events: details.filter((d) => d.breachedDate).map((d) => ({ date: d.breachedDate, title: `Appeared in breach: ${d.breachID}`, detail: d.exposedData })),
        raw: { breaches: names, details: details.map((d) => ({ id: d.breachID, date: d.breachedDate, domain: d.domain, data: d.exposedData, records: d.exposedRecords })) },
      };
    },
  },
  {
    id: 'hibp',
    name: 'Have I Been Pwned',
    category: 'Breaches',
    kind: 'analysis',
    types: ['email'],
    requires: ['HIBP_API_KEY'],
    test: { positive: 'account-exists@hibp-integration-tests.com', negative: 'opt-out@hibp-integration-tests.com' },
    async run({ query, http, env }) {
      const r = await http.json(`https://haveibeenpwned.com/api/v3/breachedaccount/${enc(query)}?truncateResponse=false`, { needs: Array, headers: { 'hibp-api-key': env.HIBP_API_KEY }, notFound: [404] });
      if (!r || !r.length) return null;
      return {
        email: query,
        breach: true,
        extra: { Breaches: r.length, 'Breach names': r.map((b) => b.Title).join(', '), 'Exposed data': unique(r.flatMap((b) => b.DataClasses || [])).join(', ') },
        tags: r.map((b) => b.Title).slice(0, 12),
        events: r.map((b) => ({ date: b.BreachDate, title: `Appeared in breach: ${b.Title}`, detail: (b.DataClasses || []).join(', ') })),
        raw: r.map((b) => ({ Name: b.Name, Title: b.Title, Domain: b.Domain, BreachDate: b.BreachDate, PwnCount: b.PwnCount, DataClasses: b.DataClasses, IsVerified: b.IsVerified, IsSensitive: b.IsSensitive })),
      };
    },
  },
  {
    id: 'emailrep',
    name: 'EmailRep',
    category: 'Reputation',
    kind: 'analysis',
    types: ['email'],
    requires: ['EMAILREP_API_KEY'],
    test: { positive: 'info@example.com' },
    async run({ query, http, env }) {
      const r = await http.json(`https://emailrep.io/${enc(query)}`, { needs: 'email', headers: { key: env.EMAILREP_API_KEY } });
      if (!r || !r.email) return null;
      const d = r.details || {};
      const day = (s) => (s === 'never' ? undefined : s?.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')); // the source writes month/day/year
      return {
        email: query,
        breach: d.data_breach || undefined,
        extra: {
          Reputation: r.reputation,
          Suspicious: r.suspicious,
          References: r.references,
          'Seen on': (d.profiles || []).join(', ') || undefined,
          'First seen': day(d.first_seen),
          'Last seen': day(d.last_seen),
          Blacklisted: d.blacklisted,
          'Malicious activity': d.malicious_activity,
          'Credentials leaked': d.credentials_leaked,
          Deliverable: d.deliverable,
          'Domain age (days)': d.days_since_domain_creation,
          Spoofable: d.spoofable,
        },
        tags: [r.reputation && `Reputation: ${r.reputation}`, r.suspicious && 'Suspicious', ...(d.profiles || [])],
        pivots: [],
        raw: r,
      };
    },
  },
  {
    id: 'hunter',
    name: 'Hunter',
    category: 'Reputation',
    kind: 'analysis',
    types: ['email'],
    requires: ['HUNTER_API_KEY'],
    test: { positive: 'support@hunter.io' },
    async run({ query, http, env }) {
      const r = await http.json(`https://api.hunter.io/v2/email-verifier?email=${enc(query)}`, { headers: { 'x-api-key': env.HUNTER_API_KEY }, timeout: 24000, notFound: [] });
      const d = r?.data;
      if (!d?.status) throw new Error(r?.errors?.[0]?.details || 'Hunter is still checking this address. Search again in a minute');
      const sources = d.sources || [];
      return {
        email: query,
        extra: { Status: d.status.replace(/_/g, ' '), Score: `${d.score} / 100`, 'Accept all': d.accept_all, Webmail: d.webmail, Disposable: d.disposable, 'Found on pages': sources.length || undefined },
        links: sources.slice(0, 20).map((s) => ({ label: `${s.domain} (seen ${s.last_seen_on || s.extracted_on})`, url: s.uri })),
        events: sources.slice(0, 10).map((s) => s.extracted_on && { date: s.extracted_on, title: `Email found on ${s.domain}` }).filter(Boolean),
        raw: d,
      };
    },
  },
];
