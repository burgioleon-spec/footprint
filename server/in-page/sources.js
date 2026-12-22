// Which sources a web page can use, and how. A browser only lets a page read the answer of another
// website if that answer carries the website's permission (CORS). Servers do not need one, so the
// full version of Footprint has more sources.
import { nameMatches } from '../modules/name.js';
import { country, enc, iso, keep } from '../modules/util.js';

/**
 * These answer a page exactly as they answer a server. Test new ones from the published address:
 * some sources (Duolingo and Farcaster's main interface) allow localhost but no other website.
 */
const SAME = new Set(`
  anilist archiveorg bitbucket bluesky chesscom codeberg codeforces codewars crates dailymotion devto drupal exercism gitea gitee github gitlab hackernews hexpm huggingface inaturalist keybase kick kitsu lemmy lichess listenbrainz
  mastodon matrix mixcloud modrinth monkeytype npm nuget opencollective openstreetmap packagist pinterest qiita showdown speedrun
  stackoverflow trello twitter vimeo wordpresscom
  breach-catalogue email-check github-email gravatar npm-email orcid-email pgp-openpgp xposedornot
  fcc-complaints phone-area phone-country phone-number
  bluesky-name github-name openalex openlibrary orcid
  crtsh dns-records observatory rdap-domain
  dnsbl ip-geolocation ip-rdap reverse-dns ripestat shodan-internetdb tor-exit
  bitcoin blockcypher ens-profile evm-wallet ofac-crypto ransomwhere tron
  image-file image-metadata reverse-image
  darkweb-manual domain-manual email-manual ip-manual name-manual phone-manual-checks username-ideas username-manual wallet-manual
`.trim().split(/\s+/));

/** These answer a page too, at a slightly different address. */
const ADDRESS = {
  wikidata: (url) => `${url}&origin=*`,
  wikipedia: (url) => `${url}&origin=*`,
  solana: (url) => url.replace('api.mainnet-beta.solana.com', 'solana-rpc.publicnode.com'),
  // Tumblr stores an answer together with the permission for the website that asked first. This asks for an answer of our own.
  tumblr: (url) => `${url}&for=${enc(location.origin)}`,
};

/** These let a page read what they say about an account, but not that there is no such account. */
const SILENT = new Set(['liberapay', 'sourceforge', 'tiktok', 'tumblr']);

/** PlayerDB passes on what the makers of games publish about a player. */
async function player(game, query, http) {
  const r = await http.raw(`https://playerdb.co/api/player/${game}/${enc(query)}`, { headers: { accept: 'application/json' } });
  const { code, data, message } = r.text.startsWith('{') ? r.json() : {};
  if (code === 'player.found') return data.player;
  if (/\.(invalid_username|invalid_id|not_found)$/.test(code)) return null;
  throw new Error(message || `PlayerDB did not answer (HTTP ${r.status})`);
}

/** Rows of a table whose cells are all in quotes. */
const csvRows = (text) => text.split(/\r?\n/).map((line) => line.slice(1, -1).split('","').map((cell) => cell.replace(/""/g, '"')));

const sanctions = keep(12 * 3600e3, async (http) => {
  const r = await http.text('https://data.opensanctions.org/datasets/latest/us_ofac_sdn/targets.simple.csv', { timeout: 25000, maxBytes: 30_000_000, shared: true });
  const [head, ...rows] = csvRows(r?.text || '');
  const at = Object.fromEntries((head || []).map((name, n) => [name, n]));
  const people = rows.filter((c) => c[at.schema] === 'Person').map((c) => ({ id: c[at.id], names: [c[at.name], ...c[at.aliases].split(';')].filter(Boolean), born: c[at.birth_date], countries: c[at.countries], sanctions: c[at.sanctions] }));
  if (!people.length) throw new Error('Could not read the OFAC list');
  return people;
});

const ransomwareClaims = keep(24 * 3600e3, (http) => http.search('https://raw.githubusercontent.com/joshhighet/ransomwatch/main/posts.json', { needs: Array, timeout: 20000, maxBytes: 10_000_000, shared: true }));

/** These need another way to ask. */
const OTHER_WAY = {
  farcaster: {
    async run({ query, http }) {
      const name = query.toLowerCase();
      if (name.endsWith('.eth')) throw new Error('This website can only look up Farcaster names without an ending such as .eth');
      if (!/^[a-z0-9][a-z0-9-]{0,15}$/.test(name)) return null;
      // Every time the name was given to an account, oldest first. Account 0 means that it was given up.
      const { transfers } = await http.search(`https://fnames.farcaster.xyz/transfers?name=${enc(name)}`, { needs: 'transfers' });
      const now = transfers.at(-1);
      if (!now?.to) return null;
      return {
        id: now.to,
        username: name,
        profile_url: `https://farcaster.xyz/${name}`,
        extra: { 'Name registered': iso(transfers[0].timestamp), 'Changed hands': transfers.length > 1 ? iso(now.timestamp) : undefined, 'Wallet that owns the name': now.owner, 'Data from': 'Farcaster name registry' },
        pivots: [{ type: 'wallet', value: now.owner, label: 'Wallet that owns the Farcaster name' }],
        raw: { transfers },
      };
    },
  },
  minecraft: {
    async run({ query, http }) {
      if (!/^\w{3,16}$/.test(query)) return null;
      const p = await player('minecraft', query, http);
      return p && { id: p.raw_id, username: p.username, picture_url: `https://mc-heads.net/avatar/${p.raw_id}/256`, profile_url: `https://namemc.com/profile/${p.raw_id}`, extra: { UUID: p.raw_id, 'Data from': 'PlayerDB' }, raw: { id: p.raw_id, name: p.username } };
    },
  },
  steam: {
    async run({ query, http }) {
      if (!/^[\w-]{2,32}$/.test(query)) return null;
      const m = (await player('steam', query, http))?.meta;
      // PlayerDB also takes account numbers. Those are not usernames.
      if (!m?.profileurl?.toLowerCase().includes(`/id/${query.toLowerCase()}`)) return null;
      return {
        id: m.steamid,
        username: m.profileurl.split('/id/')[1].replace(/\/$/, ''),
        name: m.realname,
        picture_url: m.avatarfull,
        profile_url: m.profileurl,
        location: country(m.loccountrycode),
        creation_date: iso(m.timecreated),
        last_seen: iso(m.lastlogoff),
        private: m.communityvisibilitystate !== 3,
        extra: { 'Display name': m.personaname, 'Data from': 'PlayerDB' },
        raw: m,
      };
    },
  },
  soundcloud: {
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const d = await http.json(`https://soundcloud.com/oembed?format=json&url=${enc(`https://soundcloud.com/${query.toLowerCase()}`)}`, { needs: 'author_url' });
      if (!d?.author_url) return null;
      return { id: d.html?.match(/users%2F(\d+)/)?.[1], username: d.author_url.split('/').pop(), name: d.author_name, bio: d.description, picture_url: d.thumbnail_url, profile_url: d.author_url, raw: { ...d, html: undefined } };
    },
  },
  wayback: {
    async run({ query, http }) {
      const closest = async (when) => (await http.search(`https://archive.org/wayback/available?url=${enc(query)}${when}`, { needs: 'archived_snapshots', timeout: 25000 })).archived_snapshots?.closest;
      const [first, last] = await Promise.all([closest('&timestamp=19900101'), closest('')]);
      if (!first) throw new Error('The archive named no copy. It answers like this when it has none, but also when it is busy');
      const date = (copy) => copy && iso(copy.timestamp.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6Z'));
      const all = `https://web.archive.org/web/*/${query}`;
      return {
        profile_url: all,
        extra: { 'First archived': date(first), 'Last archived': date(last) },
        links: [{ label: 'Oldest snapshot', url: first.url.replace(/^http:/, 'https:') }, { label: 'All snapshots', url: `${all}/*` }],
        events: [{ date: date(first), title: `${query} first archived by the Wayback Machine` }],
        raw: { first, last },
      };
    },
  },
  'npi-registry': {
    async run({ query, meta, http }) {
      const first = meta?.first || query.split(' ')[0];
      const last = meta?.last || query.split(' ').pop();
      if (!first || !last || first === last) throw new Error('Needs a first and a last name');
      const d = await http.search(`https://clinicaltables.nlm.nih.gov/api/npi_idv/v3/search?terms=${enc(`${first} ${last}`)}&sf=name.full&maxList=500&df=NPI,name.full,name.credential,provider_type,addr_practice.city,addr_practice.state,addr_practice.country`, { needs: Array });
      // Names are written as LAST, FIRST MIDDLE.
      const same = (full) => {
        const [family = '', given = ''] = full.toLowerCase().split(', ');
        return family === last.toLowerCase() && given.split(' ')[0] === first.toLowerCase();
      };
      const rows = (d[3] || []).filter((r) => same(r[1]));
      return rows.slice(0, 6).map(([number, full, credential, specialty, ...place]) => ({
        id: number,
        name: full.split(', ').reverse().join(' '),
        location: place.filter(Boolean).join(', ') || undefined,
        profile_url: `https://npiregistry.cms.hhs.gov/provider-view/${number}`,
        extra: { Specialty: specialty, Credential: credential, NPI: number, 'Same-name providers': rows.length },
        tags: ['Health provider'],
        raw: { number, credential, specialty },
      }));
    },
  },
  'ofac-name': {
    async run({ query, http }) {
      const rows = (await sanctions(http)).filter((p) => p.names.some((n) => nameMatches(query, n, false))).slice(0, 8);
      return rows.map((p) => ({
        id: p.id,
        name: p.names[0],
        profile_url: `https://www.opensanctions.org/entities/${p.id}/`,
        location: p.countries.split(';').map(country).filter(Boolean).join(', ') || undefined,
        extra: { 'Name match': p.names.some((n) => nameMatches(query, n, true)) ? 'Full name' : 'First and last name only', Programme: p.sanctions, Born: p.born.replace(/;/g, ', '), 'Also listed as': p.names.slice(1, 6).join(', ') || undefined, Note: 'A shared name does not mean it is the same person. Compare the birth date.', 'Data from': 'OpenSanctions (CC BY-NC 4.0)' },
        tags: ['On the OFAC list'],
        raw: p,
      }));
    },
  },
  'ransomware-live': {
    name: 'Ransomware leak claims, January 2020 to June 2025',
    test: { positive: 'hospital', negative: 'qzxv8k2m9wplt' },
    async run({ query, type, http }) {
      const word = (type === 'domain' ? query.replace(/^www\./, '').split('.')[0] : query).toLowerCase();
      if (word.length < 3) throw new Error('This name is too short to look for');
      const rows = (await ransomwareClaims(http)).filter((c) => c.post_title.toLowerCase().includes(word)).sort((a, b) => b.discovered.localeCompare(a.discovered));
      return rows.slice(0, 15).map((c) => {
        const date = c.discovered.slice(0, 10);
        return {
          name: c.post_title,
          profile_url: 'https://www.ransomware.live/',
          extra: { Group: c.group_name, 'Claimed on': date, 'Claims with this word': rows.length, Note: 'This is what the criminals claimed. This list ends in June 2025, newer claims are on ransomware.live.' },
          tags: ['Name match', c.group_name],
          events: [{ date, title: `Ransomware claim: ${c.post_title}`, detail: `by ${c.group_name}` }],
          raw: c,
        };
      });
    },
  },
};

export const SOURCES = new Set([...SAME, ...SILENT, ...Object.keys(ADDRESS), ...Object.keys(OTHER_WAY)]);

/** The source as a page can use it, or null when it cannot. */
export function adapt(mod) {
  if (!SOURCES.has(mod.id)) return null;
  if (OTHER_WAY[mod.id]) return { ...mod, ...OTHER_WAY[mod.id] };
  const change = ADDRESS[mod.id] || ((url) => url);
  const run = ({ http, ...rest }) => mod.run({
    ...rest,
    http: { ...http, json: (url, o) => http.json(change(url), o), search: (url, o) => http.search(change(url), o), text: (url, o) => http.text(change(url), o) },
  }).catch((err) => {
    throw err.hidden && SILENT.has(mod.id) ? new Error(`No answer that this page may read. ${mod.name} does this when there is no such account, but also when it refuses to answer`) : err;
  });
  return { ...mod, run };
}
