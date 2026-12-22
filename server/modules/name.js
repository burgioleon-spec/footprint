// Full-name lookups: public directories of people with a public footprint
// (open-source developers, researchers, public figures) plus optional screening sources.
import { Buffer } from 'node:buffer';
import { country, enc, iso, unique, socialPivot } from './util.js';

const fold = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Does a candidate's name match the query? exact = same tokens; loose = shares first and last token. */
export function nameMatches(query, candidate, exact) {
  const q = fold(query);
  const c = fold(candidate);
  if (!c) return false;
  if (q === c) return true;
  if (exact) return false;
  const qt = q.split(' ');
  const ct = new Set(c.split(' '));
  return ct.has(qt[0]) && ct.has(qt[qt.length - 1]);
}

const githubHeaders = (env) => ({
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
});

// Wikidata properties that hold usernames on other platforms.
const WD_HANDLES = {
  P2002: ['X/Twitter', (v) => `https://x.com/${v}`],
  P2003: ['Instagram', (v) => `https://www.instagram.com/${v}`],
  P2037: ['GitHub', (v) => `https://github.com/${v}`],
  P7085: ['TikTok', (v) => `https://www.tiktok.com/@${v}`],
  P2397: ['YouTube channel', (v) => `https://www.youtube.com/channel/${v}`],
  P2013: ['Facebook', (v) => `https://www.facebook.com/${v}`],
  P4033: ['Mastodon', (v) => (v.includes('@') ? `https://${v.split('@').pop()}/@${v.split('@')[0]}` : undefined)],
  P12361: ['Bluesky', (v) => `https://bsky.app/profile/${v}`],
  P6634: ['LinkedIn', (v) => `https://www.linkedin.com/in/${v}`],
  P11245: ['YouTube handle', (v) => `https://www.youtube.com/@${v}`],
  P345: ['IMDb', (v) => `https://www.imdb.com/name/${v}`],
  P496: ['ORCID', (v) => `https://orcid.org/${v}`],
};

function wdTime(claim) {
  const t = claim?.mainsnak?.datavalue?.value?.time;
  if (!t) return undefined;
  const m = t.match(/^([+-]\d+)-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const year = Number(m[1]);
  if (year < 1000) return undefined;
  return `${year}-${m[2] === '00' ? '01' : m[2]}-${m[3] === '00' ? '01' : m[3]}T00:00:00Z`;
}

// What the common OpenSanctions topic codes mean.
const TOPICS = {
  sanction: 'Sanctioned',
  'sanction.linked': 'Linked to sanctions',
  'role.pep': 'Politically exposed',
  'role.rca': 'Relative or associate',
  'crime.fin': 'Financial crime',
  crime: 'Crime',
  wanted: 'Wanted',
  debarment: 'Debarred',
  poi: 'Person of interest',
};

export default [
  {
    id: 'github-name',
    name: 'GitHub',
    category: 'Development',
    types: ['name'],
    test: { positive: 'Linus Torvalds' },
    async run({ query, http, env, options }) {
      const headers = githubHeaders(env);
      const r = await http.json(`https://api.github.com/search/users?q=${enc(`fullname:"${query}"`)}&per_page=8`, { needs: 'items', headers, notFound: [422] });
      const items = r?.items || [];
      if (!items.length && r?.incomplete_results) throw new Error('GitHub did not finish the search');
      if (!items.length) return null;
      const limit = env.GITHUB_TOKEN ? 6 : 3;
      const detailed = [];
      const rest = [];
      let unread;
      for (const it of items.slice(0, limit)) {
        const u = await http.json(`https://api.github.com/users/${enc(it.login)}`, { needs: 'login', headers }).catch((err) => void (unread = err));
        if (u === undefined) rest.push(it);
        else if (u && (!u.name || nameMatches(query, u.name, options.exactName))) detailed.push(u);
      }
      rest.push(...items.slice(limit));
      const out = [
        ...detailed.map((u) => ({
          id: u.id,
          username: u.login,
          name: u.name,
          picture_url: u.avatar_url,
          profile_url: u.html_url,
          bio: u.bio,
          location: u.location,
          website: u.blog,
          email: u.email,
          followers: u.followers,
          creation_date: iso(u.created_at),
          extra: { Company: u.company, 'Public repos': u.public_repos, 'X/Twitter': u.twitter_username },
          raw: u,
        })),
        ...(options.exactName ? [] : rest.map((u) => ({ username: u.login, picture_url: u.avatar_url, profile_url: u.html_url, extra: { Note: 'Name matched by GitHub search; details not loaded' }, raw: { login: u.login, id: u.id } }))),
      ];
      if (!out.length && unread) throw unread;
      return out.length ? out : null;
    },
  },
  {
    id: 'wikidata',
    name: 'Wikidata',
    category: 'Public records',
    types: ['name'],
    test: { positive: 'Ada Lovelace' },
    async run({ query, http, options }) {
      const s = await http.search(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${enc(query)}&language=en&uselang=en&type=item&limit=12&format=json`, { needs: 'search' });
      const ids = (s?.search || []).map((x) => x.id);
      if (!ids.length) return null;
      const e = await http.search(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join('|')}&props=labels|descriptions|claims|sitelinks&languages=en&sitefilter=enwiki&format=json`, { needs: 'entities' });
      const people = Object.values(e?.entities || {}).filter((x) => (x.claims?.P31 || []).some((c) => c.mainsnak?.datavalue?.value?.id === 'Q5'));
      const matched = people.filter((p) => nameMatches(query, p.labels?.en?.value, options.exactName)).slice(0, 6);
      if (!matched.length) return null;
      // Resolve labels for citizenship, occupation and birthplace in one request.
      const refIds = unique(matched.flatMap((p) => ['P27', 'P106', 'P19'].flatMap((prop) => (p.claims?.[prop] || []).slice(0, 4).map((c) => c.mainsnak?.datavalue?.value?.id)))).slice(0, 50);
      const labels = refIds.length
        ? await http.json(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${refIds.join('|')}&props=labels&languages=en&format=json`).catch(() => null)
        : null;
      const lab = (id) => labels?.entities?.[id]?.labels?.en?.value;
      const vals = (p, prop) => (p.claims?.[prop] || []).map((c) => c.mainsnak?.datavalue?.value).filter(Boolean);
      return matched.map((p) => {
        const image = vals(p, 'P18')[0];
        const links = [];
        const pivots = [];
        for (const [prop, [label, toUrl]] of Object.entries(WD_HANDLES)) {
          for (const v of vals(p, prop).slice(0, 2)) {
            const url = toUrl(String(v));
            if (url) links.push({ label: `${label}: ${v}`, url });
            if (['P2002', 'P2003', 'P2037', 'P7085', 'P11245'].includes(prop)) pivots.push({ type: 'username', value: String(v), label });
          }
        }
        const site = vals(p, 'P856')[0];
        if (site) links.unshift({ label: 'Official website', url: site });
        const enwiki = p.sitelinks?.enwiki?.title;
        if (enwiki) links.unshift({ label: 'Wikipedia article', url: `https://en.wikipedia.org/wiki/${enc(enwiki.replace(/ /g, '_'))}` });
        const born = wdTime(p.claims?.P569?.[0]);
        const died = wdTime(p.claims?.P570?.[0]);
        return {
          id: p.id,
          name: p.labels?.en?.value,
          bio: p.descriptions?.en?.value,
          picture_url: image ? `https://commons.wikimedia.org/wiki/Special:FilePath/${enc(image)}?width=400` : undefined,
          profile_url: `https://www.wikidata.org/wiki/${p.id}`,
          website: site,
          gender: { Q6581097: 'male', Q6581072: 'female' }[vals(p, 'P21')[0]?.id],
          location: (p.claims?.P27 || []).map((c) => lab(c.mainsnak?.datavalue?.value?.id)).filter(Boolean).join(', ') || undefined,
          extra: {
            Born: born?.slice(0, 10),
            Died: died?.slice(0, 10),
            Birthplace: lab(vals(p, 'P19')[0]?.id),
            Occupation: (p.claims?.P106 || []).map((c) => lab(c.mainsnak?.datavalue?.value?.id)).filter(Boolean).slice(0, 4).join(', ') || undefined,
          },
          tags: ['Public figure'],
          links,
          pivots: [...pivots, ...links.map((l) => socialPivot(l.url)).filter(Boolean)],
          events: [born && { date: born, title: `${p.labels?.en?.value} born` }, died && { date: died, title: `${p.labels?.en?.value} died` }],
          raw: { id: p.id, label: p.labels?.en?.value, description: p.descriptions?.en?.value },
        };
      });
    },
  },
  {
    id: 'orcid',
    name: 'ORCID',
    category: 'Research',
    types: ['name'],
    test: { positive: 'Josiah Carberry' },
    async run({ query, http, meta, options }) {
      const first = meta?.first || query.split(' ')[0];
      const last = meta?.last || query.split(' ').pop();
      if (!first || !last || first === last) throw new Error('Needs a first and a last name');
      const q = `given-names:${first} AND family-name:${last}`;
      const r = await http.search(`https://pub.orcid.org/v3.0/expanded-search/?q=${enc(q)}&rows=10`, { needs: 'num-found', headers: { accept: 'application/json' } });
      const rows = (r?.['expanded-result'] || []).filter((x) => nameMatches(query, `${x['given-names'] || ''} ${x['family-names'] || ''}`, options.exactName));
      if (!rows.length) return null;
      return rows.slice(0, 8).map((x) => ({
        id: x['orcid-id'],
        name: [x['given-names'], x['family-names']].filter(Boolean).join(' '),
        first_name: x['given-names'],
        last_name: x['family-names'],
        email: (x.email || []).join(', ') || undefined,
        profile_url: `https://orcid.org/${x['orcid-id']}`,
        extra: { 'Credit name': x['credit-name'], 'Other names': (x['other-name'] || []).join(', ') || undefined, Institutions: (x['institution-name'] || []).slice(0, 5).join(', ') || undefined },
        tags: ['Researcher'],
        raw: x,
      }));
    },
  },
  {
    id: 'openalex',
    name: 'OpenAlex',
    category: 'Research',
    types: ['name'],
    test: { positive: 'Josiah Carberry' },
    async run({ query, http, options, env }) {
      const r = await http.search(`https://api.openalex.org/authors?search=${enc(query)}&per-page=10`, { needs: 'results', headers: env.OPENALEX_API_KEY ? { authorization: `Bearer ${env.OPENALEX_API_KEY}` } : {} });
      const rows = (r?.results || []).filter((a) => nameMatches(query, a.display_name, options.exactName) || (a.display_name_alternatives || []).some((n) => nameMatches(query, n, options.exactName)));
      if (!rows.length) return null;
      return rows.slice(0, 8).map((a) => {
        const inst = a.last_known_institutions?.[0] || a.affiliations?.[0]?.institution;
        return {
          id: a.id?.split('/').pop(),
          name: a.display_name,
          profile_url: a.id,
          location: inst ? [inst.display_name, country(inst.country_code)].filter(Boolean).join(', ') : undefined,
          extra: { Works: a.works_count, Citations: a.cited_by_count, 'h-index': a.summary_stats?.h_index, ORCID: a.orcid?.split('/').pop(), Topics: (a.topics || []).slice(0, 3).map((t) => t.display_name).join(', ') || undefined },
          tags: ['Researcher'],
          links: a.orcid ? [{ label: 'ORCID record', url: a.orcid }] : [],
          raw: { id: a.id, display_name: a.display_name, works_count: a.works_count, cited_by_count: a.cited_by_count, orcid: a.orcid },
        };
      });
    },
  },
  {
    id: 'bluesky-name',
    name: 'Bluesky',
    category: 'Social',
    types: ['name'],
    test: { positive: 'Mark Cuban', negative: 'Qzxvk Wplthhh' },
    async run({ query, http, options }) {
      const r = await http.json(`https://public.api.bsky.app/xrpc/app.bsky.actor.searchActors?q=${enc(query)}&limit=25`, { needs: 'actors', notFound: [400] });
      // Leave out people who ask Bluesky to show their profile to signed-in visitors only.
      const actors = (r?.actors || []).filter((a) => !(a.labels || []).some((l) => l.val === '!no-unauthenticated') && nameMatches(query, a.displayName, options.exactName));
      if (!actors.length) return null;
      return actors.slice(0, 10).map((a) => ({
        id: a.did,
        username: a.handle,
        name: a.displayName,
        bio: a.description,
        picture_url: a.avatar,
        profile_url: `https://bsky.app/profile/${a.handle}`,
        creation_date: iso(a.createdAt),
        raw: a,
      }));
    },
  },
  {
    id: 'username-ideas',
    name: 'Username ideas',
    category: 'Suggested pivots',
    kind: 'links',
    types: ['name'],
    async run({ query }) {
      const parts = query
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z\s'-]/g, '')
        .split(/\s+/)
        .map((p) => p.replace(/['-]/g, ''))
        .filter(Boolean);
      if (parts.length < 2) return null;
      const f = parts[0];
      const l = parts[parts.length - 1];
      const ideas = unique([`${f}${l}`, `${f}.${l}`, `${f}_${l}`, `${f}-${l}`, `${f[0]}${l}`, `${f}${l[0]}`, `${l}${f}`, `${l}.${f}`, `${f[0]}.${l}`, `${l}${f[0]}`]);
      return {
        title: 'Usernames people with this name often use',
        subtitle: 'Select one to run a username search.',
        pivots: ideas.map((u) => ({ type: 'username', value: u, label: 'Name permutation' })),
      };
    },
  },
  {
    id: 'opensanctions',
    name: 'OpenSanctions',
    category: 'Screening',
    types: ['name'],
    requires: ['OPENSANCTIONS_API_KEY'],
    test: { positive: 'Vladimir Putin' },
    async run({ query, http, env, options }) {
      const r = await http.search(`https://api.opensanctions.org/search/default?q=${enc(query)}&limit=10&schema=Person`, { needs: 'results', headers: { authorization: `ApiKey ${env.OPENSANCTIONS_API_KEY}` } });
      const rows = (r?.results || []).filter((x) => nameMatches(query, x.caption, options.exactName));
      if (!rows.length) return null;
      const topics = (x) => unique((x.properties?.topics || []).map((t) => TOPICS[t] || t.replace(/^\w+\./, '').replace(/[._]/g, ' ')));
      return rows.map((x) => ({
        id: x.id,
        name: x.caption,
        profile_url: `https://www.opensanctions.org/entities/${x.id}/`,
        location: unique((x.properties?.nationality || x.properties?.country || []).map(country)).join(', ') || undefined,
        extra: { Listed: topics(x).join(', ') || undefined, Positions: (x.properties?.position || []).slice(0, 3).join('; ') || undefined, 'Birth date': (x.properties?.birthDate || [])[0], Datasets: (x.datasets || []).slice(0, 6).join(', '), Score: x.score },
        tags: topics(x),
        raw: x,
      }));
    },
  },
  {
    id: 'companies-house',
    name: 'Companies House (UK)',
    category: 'Corporate records',
    types: ['name'],
    requires: ['COMPANIES_HOUSE_API_KEY'],
    test: { positive: 'Richard Branson' },
    async run({ query, http, env, options }) {
      const auth = Buffer.from(`${env.COMPANIES_HOUSE_API_KEY}:`).toString('base64');
      const r = await http.search(`https://api.company-information.service.gov.uk/search/officers?q=${enc(query)}&items_per_page=15`, { needs: 'kind', headers: { authorization: `Basic ${auth}` } });
      const rows = (r?.items || []).filter((x) => nameMatches(query, x.title.replace(/,/g, ' '), options.exactName));
      if (!rows.length) return null;
      return rows.slice(0, 10).map((x) => ({
        name: x.title,
        location: x.address_snippet,
        profile_url: x.links?.self && `https://find-and-update.company-information.service.gov.uk${x.links.self}`,
        extra: { Appointments: x.appointment_count, 'Born (month/year)': x.date_of_birth ? `${x.date_of_birth.month}/${x.date_of_birth.year}` : undefined, Details: x.description },
        tags: ['Company officer'],
        raw: x,
      }));
    },
  },
];
