// More username lookups: documented public APIs, official oEmbed endpoints and public JSON
// profiles, followed by page checks for sites that only publish HTML.
import { country, enc, iso, stripHtml, NEG_USERNAME, linksToPivots, socialPivot, unique, num, unreadable } from './util.js';
import { ALL_TEXT, site } from './site.js';
import { HttpError, assertAnswer, describeStatus } from '../http.js';

const place = (...parts) => parts.filter(Boolean).join(', ') || undefined;
const link = (label, url) => (url ? { label, url } : null);

const HANDLE_URL = {
  'X/Twitter': (h) => `https://x.com/${h}`,
  Instagram: (h) => `https://www.instagram.com/${h}`,
  GitHub: (h) => `https://github.com/${h}`,
  YouTube: (h) => `https://www.youtube.com/@${h}`,
  TikTok: (h) => `https://www.tiktok.com/@${h}`,
  Facebook: (h) => `https://www.facebook.com/${h}`,
  LinkedIn: (h) => `https://www.linkedin.com/in/${h}`,
  Twitch: (h) => `https://www.twitch.tv/${h}`,
};
/** Handles a profile lists for other platforms -> links and pivots. */
function handles(map) {
  const links = [];
  const pivots = [];
  for (const [platform, value] of Object.entries(map)) {
    if (!value || typeof value !== 'string') continue;
    const isUrl = /^https?:\/\//i.test(value);
    const h = isUrl ? socialPivot(value)?.value : value.replace(/^@/, '').trim();
    const url = isUrl ? value : HANDLE_URL[platform]?.(h);
    if (url) links.push({ label: `${platform}: ${h || url}`, url });
    if (h && /^[\w.-]{2,60}$/.test(h)) pivots.push({ type: 'username', value: h, label: `${platform} handle` });
  }
  return { links, pivots };
}

const neg = NEG_USERNAME;
const user = (def) => ({ types: ['username'], ...def });

export default [
  // ------------------------------------------------------------- social
  user({
    id: 'twitter',
    name: 'X (Twitter)',
    category: 'Social',
    test: { positive: 'NASA', negative: neg },
    async run({ query, http }) {
      if (!/^\w{1,15}$/.test(query)) return null;
      const d = await http.json(`https://publish.x.com/oembed?url=${enc(`https://x.com/${query}`)}`, { needs: 'url' });
      if (!d || !d.url) return null;
      return { username: query, profile_url: `https://x.com/${query}`, extra: { Note: 'X confirms that the account exists. Its details need a signed-in visit.' }, raw: { url: d.url } };
    },
  }),
  user({
    id: 'tiktok',
    name: 'TikTok',
    category: 'Social',
    test: { positive: 'tiktok', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.]{2,24}$/.test(query)) return null;
      const d = await http.json(`https://www.tiktok.com/oembed?url=${enc(`https://www.tiktok.com/@${query}`)}`, { needs: 'author_url', notFound: [400, 404] });
      if (!d || !d.author_url) return null;
      return { username: query, name: d.author_name, profile_url: `https://www.tiktok.com/@${query}`, raw: { title: d.title, author_name: d.author_name, author_url: d.author_url } };
    },
  }),
  user({
    id: 'pinterest',
    name: 'Pinterest',
    category: 'Social',
    test: { positive: 'pinterest', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,30}$/.test(query)) return null;
      const u = (await http.json(`https://widgets.pinterest.com/v3/pidgets/users/${enc(query)}/pins/`, { needs: 'data.user' }))?.data?.user;
      if (!u) return null;
      return {
        id: u.id,
        username: query,
        name: u.full_name,
        bio: stripHtml(u.about),
        picture_url: u.image_small_url?.replace('/60x60_RS/', '/280x280_RS/'),
        profile_url: u.profile_url,
        followers: u.follower_count,
        extra: { Pins: u.pin_count },
        raw: u,
      };
    },
  }),
  user({
    id: 'threads',
    name: 'Threads',
    category: 'Social',
    test: { positive: 'zuck', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.]{1,30}$/.test(query)) return null;
      const d = await http.json(`https://www.threads.net/.well-known/webfinger?resource=${enc(`acct:${query.toLowerCase()}@threads.net`)}`, { needs: 'subject' });
      if (!d || !d.subject) return null;
      const id = (d.links || []).map((l) => l.href?.match(/\/ap\/users\/(\d+)/)?.[1]).find(Boolean);
      return { id, username: query.toLowerCase(), profile_url: `https://www.threads.net/@${query.toLowerCase()}`, extra: { 'Fediverse sharing': true, Note: 'Only accounts that share to the fediverse can be found this way.' }, raw: d };
    },
  }),
  user({
    id: 'farcaster',
    name: 'Farcaster',
    category: 'Social',
    test: { positive: 'farcaster', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9][a-z0-9.-]{0,30}$/i.test(query)) return null;
      const d = await http.json(`https://api.farcaster.xyz/v2/user-by-username?username=${enc(query.toLowerCase())}`, { needs: 'result.user', notFound: [400, 404] });
      const u = d?.result?.user;
      if (!u?.fid) return null;
      const x = d.result.extras || {};
      const wallets = unique([...(x.ethWallets || []), ...(x.solanaWallets || [])]);
      const accounts = handles(Object.fromEntries((u.connectedAccounts || []).map((a) => [a.platform === 'x' ? 'X/Twitter' : a.platform, a.username])));
      return {
        id: u.fid,
        username: u.username,
        name: u.displayName,
        bio: u.profile?.bio?.text,
        location: u.profile?.location?.description,
        website: u.profile?.url,
        picture_url: u.pfp?.url,
        banner_url: u.profile?.bannerImageUrl,
        profile_url: `https://farcaster.xyz/${u.username}`,
        followers: u.followerCount,
        following: u.followingCount,
        extra: { 'Invited by': u.referrerUsername, 'Linked wallets': wallets.join(', ') || undefined },
        links: accounts.links,
        pivots: [...accounts.pivots, ...wallets.map((w) => ({ type: 'wallet', value: w, label: 'Wallet linked on Farcaster' }))],
        raw: u,
      };
    },
  }),
  user({
    id: 'lemmy',
    name: 'Lemmy',
    category: 'Forums',
    test: { positive: 'ruud', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,30}$/.test(query)) return null;
      const d = await http.json(`https://lemmy.world/api/v3/user?username=${enc(query)}&limit=1`, { needs: 'person_view', notFound: [400, 404] });
      const p = d?.person_view?.person;
      if (!p) return null;
      const c = d.person_view.counts || {};
      return {
        id: p.id,
        username: p.name,
        name: p.display_name,
        bio: p.bio,
        picture_url: p.avatar,
        banner_url: p.banner,
        profile_url: p.actor_id,
        creation_date: iso(p.published),
        extra: { Instance: 'lemmy.world', Posts: c.post_count, Comments: c.comment_count, 'Matrix ID': p.matrix_user_id, Administrator: d.person_view.is_admin || undefined },
        tags: [p.banned && 'Banned', p.bot_account && 'Bot'],
        raw: p,
      };
    },
  }),
  user({
    id: 'lobsters',
    name: 'Lobsters',
    category: 'Forums',
    test: { positive: 'jcs', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{1,24}$/.test(query)) return null;
      const d = await http.json(`https://lobste.rs/~${enc(query)}.json`, { needs: 'username' });
      if (!d || !d.username) return null;
      const h = handles({ GitHub: d.github_username, 'X/Twitter': d.twitter_username });
      return {
        username: d.username,
        bio: stripHtml(d.about),
        picture_url: d.avatar_url && `https://lobste.rs${d.avatar_url}`,
        profile_url: `https://lobste.rs/~${d.username}`,
        creation_date: iso(d.created_at),
        extra: { Karma: d.karma, 'Invited by': d.invited_by_user, Moderator: d.is_moderator || undefined },
        ...h,
        pivots: [...h.pivots, d.invited_by_user && { type: 'username', value: d.invited_by_user, label: 'Invited by' }],
        raw: d,
      };
    },
  }),
  user({
    id: 'matrix',
    name: 'Matrix',
    category: 'Messaging',
    test: { positive: 'matthew', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9._=/-]{1,60}$/i.test(query)) return null;
      const mxid = `@${query.toLowerCase()}:matrix.org`;
      const d = await http.json(`https://matrix-client.matrix.org/_matrix/client/v3/profile/${enc(mxid)}`, { notFound: [400, 404] });
      if (!d) return null;
      if (d.errcode || d.error) throw unreadable();
      return { username: query.toLowerCase(), name: d.displayname, profile_url: `https://matrix.to/#/${mxid}`, extra: { 'Matrix ID': mxid, 'Has avatar': Boolean(d.avatar_url) }, raw: d };
    },
  }),

  // ------------------------------------------------------------- blogging
  user({
    id: 'tumblr',
    name: 'Tumblr',
    category: 'Blogging',
    test: { positive: 'staff', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/i.test(query)) return null;
      const name = query.toLowerCase();
      const r = await http.text(`https://${name}.tumblr.com/api/read/json?num=1`);
      if (!r) return null;
      const m = r.text.match(/^var tumblr_api_read = ([\s\S]*?);\s*$/);
      if (!m) throw unreadable();
      const d = JSON.parse(m[1]);
      const b = d.tumblelog || {};
      const last = iso(d.posts?.[0]?.['unix-timestamp']);
      return {
        id: b.uuid,
        username: b.name || name,
        name: b.title && b.title !== b.name ? stripHtml(b.title) : undefined,
        bio: stripHtml(b.description),
        profile_url: `https://${name}.tumblr.com/`,
        last_seen: last,
        extra: { Posts: num(d['posts-total']), 'Blog time zone': b.timezone, 'Custom domain': b.cname || undefined },
        events: [last && { date: last, title: 'Latest Tumblr post' }],
        raw: { tumblelog: b, posts_total: d['posts-total'] },
      };
    },
  }),
  user({
    id: 'wordpresscom',
    name: 'WordPress.com',
    category: 'Blogging',
    test: { positive: 'discover', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9-]{3,50}$/i.test(query)) return null;
      const site = `${query.toLowerCase()}.wordpress.com`;
      const r = await http.raw(`https://public-api.wordpress.com/rest/v1.1/sites/${enc(site)}`);
      if (r.status === 404) return null;
      if (r.status === 403 && /private blog/i.test(r.text)) return { username: query.toLowerCase(), profile_url: `https://${site}`, private: true, extra: { Note: 'This blog exists, but only its members can read it' } };
      if (!r.ok) throw new HttpError(r.status, describeStatus(r));
      assertAnswer(r);
      const d = r.json();
      if (!d.ID) throw unreadable();
      return {
        id: d.ID,
        username: query.toLowerCase(),
        name: d.name,
        bio: /^just another .*(site|blog|weblog)$/i.test(d.description) ? undefined : d.description, // what WordPress fills in
        picture_url: d.icon?.img,
        profile_url: d.URL,
        followers: d.subscribers_count,
        private: d.is_private,
        raw: { ID: d.ID, name: d.name, description: d.description, URL: d.URL, subscribers_count: d.subscribers_count },
      };
    },
  }),
  user({
    id: 'blogger',
    name: 'Blogger',
    category: 'Blogging',
    test: { positive: 'android-developers', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9-]{2,37}$/i.test(query)) return null;
      const d = await http.json(`https://${query.toLowerCase()}.blogspot.com/feeds/posts/default?alt=json&max-results=1`, { needs: 'feed' });
      const f = d?.feed;
      if (!f) return null;
      const author = f.author?.[0]?.name?.$t;
      const page = (f.link || []).find((l) => l.rel === 'alternate')?.href;
      return {
        username: query.toLowerCase(),
        name: author && !/^(unknown|blogger)$/i.test(author) ? author : undefined,
        bio: stripHtml(f.subtitle?.$t),
        profile_url: page || `https://${query.toLowerCase()}.blogspot.com/`,
        last_seen: iso(f.updated?.$t),
        extra: { 'Blog title': f.title?.$t, Posts: num(f.openSearch$totalResults?.$t), 'Blog ID': f.id?.$t?.split('blog-').pop() },
        raw: { title: f.title?.$t, author, updated: f.updated?.$t },
      };
    },
  }),
  user({
    id: 'zenn',
    name: 'Zenn',
    category: 'Blogging',
    test: { positive: 'catnose99', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,20}$/.test(query)) return null;
      const u = (await http.json(`https://zenn.dev/api/users/${enc(query.toLowerCase())}`, { needs: 'user' }))?.user;
      if (!u) return null;
      return {
        id: u.id,
        username: u.username,
        name: u.name,
        bio: u.bio,
        website: u.website_url,
        picture_url: u.avatar_url,
        profile_url: `https://zenn.dev/${u.username}`,
        followers: u.follower_count,
        following: u.following_user_count,
        extra: { Articles: u.articles_count, Scraps: u.scraps_count },
        ...handles({ GitHub: u.github_username, 'X/Twitter': u.twitter_username }),
        raw: u,
      };
    },
  }),
  user({
    id: 'qiita',
    name: 'Qiita',
    category: 'Blogging',
    test: { positive: 'yaotti', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{3,40}$/.test(query)) return null;
      const u = await http.json(`https://qiita.com/api/v2/users/${enc(query)}`, { needs: 'id' });
      if (!u || !u.id) return null;
      return {
        id: u.permanent_id,
        username: u.id,
        name: u.name,
        bio: u.description,
        location: u.location,
        website: u.website_url,
        picture_url: u.profile_image_url,
        profile_url: `https://qiita.com/${u.id}`,
        followers: u.followers_count,
        following: u.followees_count,
        extra: { Articles: u.items_count, Organization: u.organization },
        ...handles({ GitHub: u.github_login_name, 'X/Twitter': u.twitter_screen_name, Facebook: u.facebook_id, LinkedIn: u.linkedin_id }),
        raw: u,
      };
    },
  }),
  user({
    id: 'note',
    name: 'note',
    category: 'Blogging',
    test: { positive: 'info', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,16}$/.test(query)) return null;
      const u = (await http.json(`https://note.com/api/v2/creators/${enc(query)}`, { needs: 'data.urlname' }))?.data;
      if (!u || !u.urlname) return null;
      return {
        id: u.id,
        username: u.urlname,
        name: u.nickname,
        bio: u.profile,
        picture_url: u.profileImageUrl,
        banner_url: u.headerImageUrl,
        profile_url: `https://note.com/${u.urlname}`,
        followers: u.showFollowCount ? u.followerCount : undefined,
        verified: u.isOfficial || undefined,
        extra: { Notes: u.noteCount, Magazines: u.magazineCount },
        ...handles({ 'X/Twitter': u.socials?.twitter?.nickname || u.socials?.twitter?.screenName }),
        raw: { id: u.id, urlname: u.urlname, nickname: u.nickname, noteCount: u.noteCount },
      };
    },
  }),

  // ------------------------------------------------------------- development
  user({
    id: 'stackoverflow',
    name: 'Stack Overflow',
    category: 'Development',
    types: ['username', 'name'],
    reliable: false, // display names are not unique
    test: { positive: 'Jon Skeet', negative: neg },
    async run({ query, http }) {
      const d = await http.search(`https://api.stackexchange.com/2.3/users?order=desc&sort=reputation&inname=${enc(query)}&site=stackoverflow&pagesize=20`, { needs: 'items', cacheTtl: 3600e3 });
      const rows = (d?.items || []).filter((u) => u.display_name?.toLowerCase() === query.toLowerCase()).slice(0, 5);
      if (!rows.length) return null;
      return rows.map((u) => ({
        id: u.user_id,
        username: u.display_name.includes(' ') ? undefined : u.display_name,
        name: u.display_name,
        location: u.location,
        website: u.website_url,
        picture_url: u.profile_image,
        profile_url: u.link,
        creation_date: iso(u.creation_date),
        last_seen: iso(u.last_access_date),
        extra: { Reputation: u.reputation, 'Gold badges': u.badge_counts?.gold, 'Network account ID': u.account_id },
        tags: ['Same display name'],
        raw: u,
      }));
    },
  }),
  user({
    id: 'bitbucket',
    name: 'Bitbucket',
    category: 'Development',
    test: { positive: 'atlassian', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,62}$/.test(query)) return null;
      const d = await http.json(`https://api.bitbucket.org/2.0/workspaces/${enc(query.toLowerCase())}`, { needs: 'slug', notFound: [400, 404] });
      if (!d || !d.slug) return null;
      return {
        id: d.uuid,
        username: d.slug,
        name: d.name,
        picture_url: d.links?.avatar?.href,
        profile_url: d.links?.html?.href,
        creation_date: iso(d.created_on),
        extra: { Workspace: d.is_personal ? 'Personal' : 'Team', 'Private workspace': d.is_private },
        raw: { uuid: d.uuid, name: d.name, slug: d.slug, created_on: d.created_on, is_personal: d.is_personal },
      };
    },
  }),
  user({
    id: 'sourceforge',
    name: 'SourceForge',
    category: 'Development',
    test: { positive: 'brondsem', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9-]{3,30}$/i.test(query)) return null;
      const d = await http.json(`https://sourceforge.net/rest/u/${enc(query.toLowerCase())}/profile`, { needs: 'username' });
      if (!d || !d.username) return null;
      const socials = (d.socialnetworks || []).filter((s) => /^https?:/.test(s.accounturl || '')).map((s) => ({ label: s.socialnetwork, url: s.accounturl }));
      return {
        username: d.username,
        name: d.name,
        location: place(d.localization?.city, d.localization?.country),
        website: d.webpages?.[0],
        gender: d.sex && d.sex !== 'Unknown' ? d.sex.toLowerCase() : undefined,
        profile_url: `https://sourceforge.net/u/${d.username}/profile/`,
        creation_date: iso(d.joined && `${d.joined.replace(' ', 'T')}Z`),
        extra: { Projects: d.projects?.length, 'Project names': (d.projects || []).slice(0, 10).map((p) => p.name).join(', ') || undefined },
        links: socials,
        pivots: linksToPivots(socials),
        raw: { username: d.username, name: d.name, joined: d.joined, projects: (d.projects || []).map((p) => p.name) },
      };
    },
  }),
  user({
    id: 'gitea',
    name: 'Gitea',
    category: 'Development',
    test: { positive: 'lunny', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{1,40}$/.test(query)) return null;
      const d = await http.json(`https://gitea.com/api/v1/users/${enc(query)}`, { needs: 'login' });
      if (!d || !d.login) return null;
      return {
        id: d.id,
        username: d.login,
        name: d.full_name,
        bio: d.description,
        location: d.location,
        website: d.website,
        email: d.email && !/noreply/.test(d.email) ? d.email : undefined,
        picture_url: d.avatar_url,
        profile_url: d.html_url,
        followers: d.followers_count,
        following: d.following_count,
        creation_date: iso(d.created),
        extra: { 'Starred repos': d.starred_repos_count },
        raw: d,
      };
    },
  }),
  user({
    id: 'gitee',
    name: 'Gitee',
    category: 'Development',
    test: { positive: 'y_project', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const d = await http.json(`https://gitee.com/api/v5/users/${enc(query)}`, { needs: 'login' });
      if (!d || !d.login) return null;
      return {
        id: d.id,
        username: d.login,
        name: d.name,
        bio: d.bio,
        website: d.blog,
        email: d.email,
        picture_url: d.avatar_url,
        profile_url: d.html_url,
        followers: d.followers,
        following: d.following,
        creation_date: iso(d.created_at),
        extra: { 'Public repos': d.public_repos, Company: d.company, Profession: d.profession },
        raw: d,
      };
    },
  }),
  user({
    id: 'crates',
    name: 'crates.io',
    category: 'Development',
    test: { positive: 'alexcrichton', negative: neg },
    async run({ query, http }) {
      if (!/^[A-Za-z0-9-]{1,39}$/.test(query)) return null;
      const u = (await http.json(`https://crates.io/api/v1/users/${enc(query)}`, { needs: 'user' }))?.user;
      if (!u) return null;
      return {
        id: u.id,
        username: u.login,
        name: u.name,
        picture_url: u.avatar,
        profile_url: `https://crates.io/users/${u.login}`,
        creation_date: iso(u.created_at),
        links: [link('GitHub', u.url)],
        pivots: linksToPivots([{ url: u.url }]),
        raw: u,
      };
    },
  }),
  user({
    id: 'rubygems',
    name: 'RubyGems',
    category: 'Development',
    test: { positive: 'tenderlove', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const gems = await http.json(`https://rubygems.org/api/v1/owners/${enc(query)}/gems.json`, { needs: Array });
      if (!Array.isArray(gems)) return null;
      const dates = gems.map((g) => g.version_created_at).filter(Boolean).sort();
      return {
        username: query,
        profile_url: `https://rubygems.org/profiles/${query}`,
        last_seen: iso(dates[dates.length - 1]),
        extra: { Gems: gems.length, 'Gem names': gems.sort((a, b) => b.downloads - a.downloads).slice(0, 12).map((g) => g.name).join(', ') || undefined, Downloads: gems.reduce((n, g) => n + (g.downloads || 0), 0) || undefined },
        raw: gems.slice(0, 25).map((g) => ({ name: g.name, version: g.version, downloads: g.downloads, authors: g.authors })),
      };
    },
  }),
  user({
    id: 'packagist',
    name: 'Packagist',
    category: 'Development',
    test: { positive: 'symfony', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9]([_.-]?[a-z0-9]+)*$/i.test(query)) return null;
      const d = await http.search(`https://packagist.org/packages/list.json?vendor=${enc(query.toLowerCase())}`, { needs: 'packageNames' });
      const names = d?.packageNames || [];
      if (!names.length) return null;
      return { username: query.toLowerCase(), profile_url: `https://packagist.org/packages/${enc(query.toLowerCase())}/`, extra: { Packages: names.length, 'Package names': names.slice(0, 12).join(', ') }, raw: { packages: names.slice(0, 100) } };
    },
  }),
  user({
    id: 'nuget',
    name: 'NuGet',
    category: 'Development',
    test: { positive: 'newtonsoft', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{2,60}$/.test(query)) return null;
      const d = await http.search(`https://azuresearch-usnc.nuget.org/query?q=${enc(`owner:${query}`)}&take=20`, { needs: 'data' });
      const mine = (d?.data || []).filter((p) => (p.owners || []).some((o) => o.toLowerCase() === query.toLowerCase()));
      if (!mine.length) return null;
      return { username: query, profile_url: `https://www.nuget.org/profiles/${query}`, extra: { Packages: d.totalHits, 'Package names': mine.slice(0, 12).map((p) => p.id).join(', ') }, raw: mine.slice(0, 20).map((p) => ({ id: p.id, version: p.version, authors: p.authors })) };
    },
  }),
  user({
    id: 'hexpm',
    name: 'Hex',
    category: 'Development',
    test: { positive: 'ericmj', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{3,40}$/.test(query)) return null;
      const d = await http.json(`https://hex.pm/api/users/${enc(query)}`, { needs: 'username' });
      if (!d || !d.username) return null;
      const links = Object.entries(d.handles || {}).filter(([, v]) => /^https?:/.test(v)).map(([k, v]) => ({ label: k, url: v }));
      return {
        username: d.username,
        name: d.full_name,
        email: d.email,
        profile_url: `https://hex.pm/users/${d.username}`,
        creation_date: iso(d.inserted_at),
        extra: { Packages: d.packages?.length, 'Package names': (d.packages || []).slice(0, 12).map((p) => p.name).join(', ') || undefined },
        links,
        pivots: linksToPivots(links),
        raw: { username: d.username, email: d.email, handles: d.handles, inserted_at: d.inserted_at },
      };
    },
  }),
  user({
    id: 'cpan',
    name: 'CPAN',
    category: 'Development',
    types: ['username', 'email'],
    test: { positive: 'ETHER', negative: neg },
    async run({ query, type, http }) {
      let d;
      if (type === 'email') {
        const r = await http.json(`https://fastapi.metacpan.org/v1/author/_search?q=${enc(`email:"${query.replace(/["\\]/g, '')}"`)}&size=3`, { needs: 'hits.hits', notFound: [400] });
        d = (r?.hits?.hits || []).map((h) => h._source).find((a) => (a?.email || []).some((e) => e.toLowerCase() === query.toLowerCase()));
      } else {
        if (!/^[A-Z][A-Z0-9-]{1,8}$/i.test(query)) return null;
        d = await http.json(`https://fastapi.metacpan.org/v1/author/${enc(query.toUpperCase())}`, { needs: 'pauseid' });
      }
      if (!d || !d.pauseid) return null;
      const urls = { github: 'https://github.com/', twitter: 'https://x.com/', stackoverflow: 'https://stackoverflow.com/users/', linkedin: 'https://www.linkedin.com/in/' };
      const links = (d.profile || []).filter((p) => urls[p.name] && p.id).map((p) => ({ label: `${p.name}: ${p.id}`, url: urls[p.name] + p.id }));
      return {
        username: d.pauseid,
        name: d.name,
        email: (d.email || []).join(', ') || undefined,
        location: place(d.city, d.region, country(d.country)),
        website: d.website?.[0],
        picture_url: d.gravatar_url,
        profile_url: `https://metacpan.org/author/${d.pauseid}`,
        extra: { Releases: d.release_count?.cpan },
        links,
        pivots: linksToPivots(links),
        raw: { pauseid: d.pauseid, name: d.name, city: d.city, country: d.country, profile: d.profile, updated: d.updated },
      };
    },
  }),
  user({
    id: 'aur',
    name: 'Arch User Repository',
    category: 'Development',
    test: { positive: 'yan12125', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{3,40}$/.test(query)) return null;
      const d = await http.search(`https://aur.archlinux.org/rpc/v5/search/${enc(query)}?by=maintainer`, { needs: 'results' });
      if (d.error) throw new Error(`The source reported a problem: ${d.error}`);
      const rows = d.results;
      if (!rows.length) return null;
      const first = Math.min(...rows.map((r) => r.FirstSubmitted).filter(Boolean));
      return {
        username: rows[0].Maintainer,
        profile_url: `https://aur.archlinux.org/packages?K=${enc(rows[0].Maintainer)}&SeB=m`,
        last_seen: iso(Math.max(...rows.map((r) => r.LastModified || 0))),
        extra: { 'Packages maintained': rows.length, 'Package names': rows.slice(0, 12).map((r) => r.Name).join(', '), 'Oldest package': iso(first) },
        raw: rows.slice(0, 25).map((r) => ({ name: r.Name, version: r.Version, updated: r.LastModified })),
      };
    },
  }),
  user({
    id: 'drupal',
    name: 'Drupal.org',
    category: 'Development',
    test: { positive: 'dries', negative: neg },
    async run({ query, http }) {
      const d = await http.json(`https://www.drupal.org/api-d7/user.json?name=${enc(query)}`, { needs: 'list', notFound: [404] });
      const u = d?.list?.[0];
      if (!u) return null;
      const site = u.field_websites?.[0]?.url;
      return {
        id: u.uid,
        username: u.name,
        name: [u.field_first_name, u.field_last_name].filter(Boolean).join(' ') || undefined,
        first_name: u.field_first_name || undefined,
        last_name: u.field_last_name || undefined,
        bio: stripHtml(u.field_bio?.value),
        location: Array.isArray(u.field_country) ? u.field_country.filter((c) => typeof c === 'string').join(', ') || undefined : undefined,
        website: site,
        profile_url: `https://www.drupal.org/u/${enc(u.name)}`,
        creation_date: iso(num(u.created)),
        extra: { Pronouns: u.field_user_pronouns, 'Slack name': u.field_slack || undefined },
        raw: { uid: u.uid, name: u.name, created: u.created, first: u.field_first_name, last: u.field_last_name },
      };
    },
  }),
  user({
    id: 'codewars',
    name: 'Codewars',
    category: 'Development',
    test: { positive: 'jhoffner', negative: neg },
    async run({ query, http }) {
      if (!/^[\w .-]{2,40}$/.test(query)) return null;
      const d = await http.json(`https://www.codewars.com/api/v1/users/${enc(query)}`, { needs: 'username' });
      if (!d || !d.username) return null;
      return {
        id: d.id,
        username: d.username,
        name: d.name,
        profile_url: `https://www.codewars.com/users/${enc(d.username)}`,
        extra: { Rank: d.ranks?.overall?.name, Honor: d.honor, Clan: d.clan, 'Challenges completed': d.codeChallenges?.totalCompleted, Skills: (d.skills || []).join(', ') || undefined },
        tags: [d.ranks?.overall?.name],
        raw: d,
      };
    },
  }),
  user({
    id: 'hackerrank',
    name: 'HackerRank',
    category: 'Development',
    test: { positive: 'shashank21j', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,40}$/.test(query)) return null;
      const u = (await http.json(`https://www.hackerrank.com/rest/contests/master/hackers/${enc(query)}/profile`, { needs: 'model', browser: true }))?.model;
      if (!u || u.deleted) return null;
      const h = handles({ LinkedIn: u.linkedin_url, GitHub: u.github_url });
      return {
        id: u.id,
        username: u.username,
        name: u.name || [u.personal_first_name, u.personal_last_name].filter(Boolean).join(' ') || undefined,
        bio: u.short_bio,
        location: u.country,
        website: u.website,
        picture_url: u.has_avatar_url ? u.avatar : undefined,
        profile_url: `https://www.hackerrank.com/profile/${u.username}`,
        creation_date: iso(u.created_at),
        extra: { School: u.school, Company: u.company, 'Job title': u.job_title, Level: u.level },
        ...h,
        raw: { id: u.id, username: u.username, name: u.name, country: u.country, created_at: u.created_at },
      };
    },
  }),
  user({
    id: 'observable',
    name: 'Observable',
    category: 'Development',
    test: { positive: 'mbostock', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const u = await http.json(`https://api.observablehq.com/user/@${enc(query.toLowerCase())}`, { needs: 'login' });
      if (!u || !u.login) return null;
      const links = (u.links || []).filter((l) => l?.url).map((l) => ({ label: l.label || l.url, url: l.url }));
      return { id: u.id, username: u.login, name: u.name, bio: u.bio, website: u.home_url, email: u.profile_email, picture_url: u.avatar_url, profile_url: `https://observablehq.com/@${u.login}`, extra: { Pronouns: u.pronouns, Plan: u.tier }, links, pivots: linksToPivots(links), raw: u };
    },
  }),
  user({
    id: 'trello',
    name: 'Trello',
    category: 'Productivity',
    test: { positive: 'trello', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,40}$/.test(query)) return null;
      const d = await http.json(`https://trello.com/1/members/${enc(query.toLowerCase())}`, { needs: 'username', notFound: [400, 404] });
      if (!d || !d.username) return null;
      return {
        id: d.id,
        username: d.username,
        name: d.fullName,
        bio: d.bio,
        picture_url: d.avatarUrl ? `${d.avatarUrl}/170.png` : undefined,
        profile_url: d.url,
        // Trello IDs start with the creation time in hexadecimal seconds.
        creation_date: /^[0-9a-f]{24}$/.test(d.id) ? iso(parseInt(d.id.slice(0, 8), 16)) : undefined,
        extra: { 'Public boards': d.idBoards?.length || undefined, Initials: d.initials },
        raw: { id: d.id, username: d.username, fullName: d.fullName, memberType: d.memberType },
      };
    },
  }),

  // ------------------------------------------------------------- creators, funding
  user({
    id: 'opencollective',
    name: 'Open Collective',
    category: 'Creators',
    test: { positive: 'babel', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,60}$/.test(query)) return null;
      const d = await http.json(`https://opencollective.com/${enc(query.toLowerCase())}.json`, { needs: 'slug' });
      if (!d || !d.slug) return null;
      const money = (n) => (n === undefined || n === null ? undefined : `${(n / 100).toLocaleString('en-US')} ${d.currency}`);
      return { username: d.slug, picture_url: d.image, profile_url: `https://opencollective.com/${d.slug}`, extra: { Balance: money(d.balance), 'Yearly income': money(d.yearlyIncome), Backers: d.backersCount }, raw: d };
    },
  }),
  user({
    id: 'liberapay',
    name: 'Liberapay',
    category: 'Creators',
    test: { positive: 'Changaco', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{2,32}$/.test(query)) return null;
      const d = await http.json(`https://liberapay.com/${enc(query)}/public.json`, { needs: 'id', notFound: [404, 410] });
      if (!d || !d.id) return null;
      return {
        id: d.id,
        username: d.username,
        name: d.display_name,
        bio: d.summaries?.[0]?.content,
        picture_url: d.avatar,
        profile_url: `https://liberapay.com/${enc(d.username || query)}/`,
        extra: { Type: d.kind, Patrons: d.npatrons, 'Receiving per week': d.receiving ? `${d.receiving.amount} ${d.receiving.currency}` : undefined },
        raw: { id: d.id, username: d.username, kind: d.kind, npatrons: d.npatrons },
      };
    },
  }),

  // ------------------------------------------------------------- video, music, photo
  user({
    id: 'vimeo',
    name: 'Vimeo',
    category: 'Video',
    test: { positive: 'staff', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,60}$/.test(query)) return null;
      const d = await http.json(`https://vimeo.com/api/v2/${enc(query)}/info.json`, { needs: 'id' });
      if (!d || !d.id) return null;
      return {
        id: d.id,
        username: query,
        name: d.display_name,
        bio: stripHtml(d.bio),
        location: d.location,
        website: d.url,
        picture_url: d.portrait_huge || d.portrait_large,
        profile_url: d.profile_url,
        creation_date: iso(d.created_on && `${d.created_on.replace(' ', 'T')}Z`),
        premium: d.is_plus === '1' || d.is_pro === '1' || undefined,
        extra: { Videos: d.total_videos_uploaded, 'Videos liked': d.total_videos_liked, Following: d.total_contacts },
        raw: d,
      };
    },
  }),
  user({
    id: 'dailymotion',
    name: 'Dailymotion',
    category: 'Video',
    test: { positive: 'dailymotion', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{2,60}$/.test(query)) return null;
      const f = 'id,username,screenname,url,description,country,city,created_time,followers_total,following_total,videos_total,avatar_360_url,verified,website_url,twitter_url,facebook_url,instagram_url';
      const d = await http.json(`https://api.dailymotion.com/user/${enc(query)}?fields=${f}`, { needs: 'id', notFound: [400, 404] });
      if (!d || !d.id) return null;
      return {
        id: d.id,
        username: d.username,
        name: d.screenname,
        bio: d.description,
        location: place(d.city, country(d.country)),
        website: d.website_url,
        picture_url: d.avatar_360_url,
        profile_url: d.url,
        followers: d.followers_total,
        following: d.following_total,
        verified: d.verified,
        creation_date: iso(d.created_time),
        extra: { Videos: d.videos_total },
        ...handles({ 'X/Twitter': d.twitter_url, Facebook: d.facebook_url, Instagram: d.instagram_url }),
        raw: d,
      };
    },
  }),
  user({
    id: 'kick',
    name: 'Kick',
    category: 'Video',
    test: { positive: 'kick', negative: neg },
    async run({ query, http }) {
      if (!/^\w{3,25}$/.test(query)) return null;
      const d = await http.json(`https://kick.com/api/v2/channels/${enc(query.toLowerCase())}`, { needs: 'slug' });
      if (!d || !d.slug) return null;
      const u = d.user || {};
      return {
        id: d.user_id,
        username: u.username || d.slug,
        bio: u.bio,
        picture_url: u.profile_pic,
        banner_url: d.banner_image?.url,
        profile_url: `https://kick.com/${d.slug}`,
        followers: num(d.followers_count),
        verified: Boolean(d.verified),
        // Chat rooms opened with the channel, except for channels older than the current chat system.
        extra: { 'Chat room opened': iso(d.chatroom?.created_at), Banned: d.is_banned || undefined, 'Live now': Boolean(d.livestream), Discord: u.discord || undefined },
        tags: [d.livestream && 'Live now', d.is_banned && 'Banned'],
        ...handles({ 'X/Twitter': u.twitter, Instagram: u.instagram, YouTube: u.youtube, TikTok: u.tiktok, Facebook: u.facebook }),
        raw: { id: d.id, slug: d.slug, followers_count: d.followers_count, user: u },
      };
    },
  }),
  user({
    id: 'bandlab',
    name: 'BandLab',
    category: 'Music',
    test: { positive: 'bandlab', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{2,40}$/.test(query)) return null;
      const d = await http.json(`https://www.bandlab.com/api/v1.3/users/${enc(query)}`, { needs: 'id' });
      if (!d || !d.id) return null;
      const l = d.links || {};
      return {
        id: d.id,
        username: d.username || query,
        name: d.name,
        bio: d.about,
        location: d.place?.name,
        website: l.website,
        picture_url: d.picture?.isDefault ? undefined : d.picture?.url && `${d.picture.url.replace(/\/$/, '')}/640x640`,
        profile_url: `https://www.bandlab.com/${d.username || query}`,
        followers: d.counters?.followers,
        following: d.counters?.following,
        verified: d.isVerified,
        private: d.isPrivate,
        creation_date: iso(d.createdOn),
        extra: { Plays: d.counters?.plays, Skills: (d.skills || []).slice(0, 8).map((s) => s.name).join(', ') || undefined },
        ...handles({ YouTube: l.youTube, Instagram: l.instagram, TikTok: l.tikTok, 'X/Twitter': l.twitter, Facebook: l.facebook }),
        raw: { id: d.id, name: d.name, counters: d.counters, createdOn: d.createdOn },
      };
    },
  }),
  user({
    id: 'listenbrainz',
    name: 'ListenBrainz',
    category: 'Music',
    test: { positive: 'rob', negative: neg },
    async run({ query, http }) {
      if (!/^[\w .-]{2,64}$/.test(query)) return null;
      const d = await http.json(`https://api.listenbrainz.org/1/user/${enc(query)}/listen-count`, { needs: 'payload' });
      if (!d?.payload) return null;
      const last = await http.json(`https://api.listenbrainz.org/1/user/${enc(query)}/listens?count=1`).catch(() => null);
      const at = last?.payload?.latest_listen_ts;
      return { username: query, profile_url: `https://listenbrainz.org/user/${enc(query)}/`, last_seen: iso(at), extra: { Listens: d.payload.count }, raw: d.payload };
    },
  }),

  // ------------------------------------------------------------- gaming, entertainment
  user({
    id: 'gamejolt',
    name: 'Game Jolt',
    category: 'Gaming',
    test: { positive: 'CROS', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{3,30}$/.test(query)) return null;
      const p = (await http.json(`https://gamejolt.com/site-api/web/profile/@${enc(query)}`, { needs: 'payload.user' }))?.payload;
      const u = p?.user;
      if (!u) return null;
      return {
        id: u.id,
        username: u.username,
        name: u.display_name,
        website: u.web_site,
        picture_url: u.img_avatar,
        profile_url: `https://gamejolt.com/@${u.username}`,
        followers: u.follower_count,
        following: u.following_count,
        verified: u.is_verified,
        creation_date: iso(u.created_on),
        extra: { Type: u.type, Games: p.gamesCount, Trophies: p.trophyCount },
        raw: { id: u.id, username: u.username, type: u.type, created_on: u.created_on },
      };
    },
  }),
  user({
    id: 'modrinth',
    name: 'Modrinth',
    category: 'Gaming',
    test: { positive: 'jellysquid3', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const u = await http.json(`https://api.modrinth.com/v2/user/${enc(query)}`, { needs: 'id' });
      if (!u || !u.id) return null;
      return { id: u.id, username: u.username, name: u.name, bio: u.bio, picture_url: u.avatar_url, profile_url: `https://modrinth.com/user/${u.username}`, creation_date: iso(u.created), extra: { Role: u.role }, raw: u };
    },
  }),
  user({
    id: 'tetrio',
    name: 'TETR.IO',
    category: 'Gaming',
    test: { positive: 'osk', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{3,16}$/.test(query)) return null;
      const u = (await http.json(`https://ch.tetr.io/api/users/${enc(query.toLowerCase())}`, { needs: 'data.username' }))?.data;
      if (!u || !u.username) return null;
      const c = u.connections || {};
      return {
        id: u._id,
        username: u.username,
        bio: u.bio,
        location: country(u.country),
        picture_url: u.avatar_revision ? `https://tetr.io/user-content/avatars/${u._id}.jpg?rv=${u.avatar_revision}` : undefined,
        profile_url: `https://ch.tetr.io/u/${u.username}`,
        creation_date: iso(u.ts) || (/^[0-9a-f]{24}$/.test(u._id) ? iso(parseInt(u._id.slice(0, 8), 16)) : undefined),
        premium: u.supporter,
        extra: { Role: u.role, 'Games played': u.gamesplayed > 0 ? u.gamesplayed : undefined, 'Hours played': u.gametime > 0 ? Math.round(u.gametime / 3600) : undefined, Discord: c.discord?.username },
        tags: [u.role !== 'user' && u.role, u.badstanding && 'Bad standing'],
        ...handles({ Twitch: c.twitch?.username, 'X/Twitter': c.twitter?.username }),
        raw: { _id: u._id, username: u.username, role: u.role, country: u.country, connections: c },
      };
    },
  }),
  user({
    id: 'showdown',
    name: 'Pokémon Showdown',
    category: 'Gaming',
    test: { positive: 'zarel', negative: neg },
    async run({ query, http }) {
      const id = query.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!id || id.length > 18) return null;
      const d = await http.json(`https://pokemonshowdown.com/users/${id}.json`, { needs: 'registertime' });
      if (!d || !d.registertime) return null;
      return { username: id, name: d.username?.toLowerCase() === id ? undefined : d.username, profile_url: `https://pokemonshowdown.com/users/${id}`, creation_date: iso(d.registertime), extra: { 'Rated formats': Object.keys(d.ratings || {}).length || undefined }, raw: d };
    },
  }),
  user({
    id: 'monkeytype',
    name: 'Monkeytype',
    category: 'Gaming',
    test: { positive: 'Miodec', negative: neg },
    async run({ query, http }) {
      if (!/^[\w.-]{1,16}$/.test(query)) return null;
      const d = (await http.json(`https://api.monkeytype.com/users/${enc(query)}/profile`, { needs: 'data.name' }))?.data;
      if (!d || !d.name) return null;
      const s = d.details?.socialProfiles || {};
      return {
        username: d.name,
        bio: d.details?.bio,
        website: s.website,
        picture_url: d.discordId && d.discordAvatar ? `https://cdn.discordapp.com/avatars/${d.discordId}/${d.discordAvatar}.png` : undefined,
        profile_url: `https://monkeytype.com/profile/${enc(d.name)}`,
        creation_date: iso(d.addedAt),
        premium: d.isPremium,
        extra: { 'Tests completed': d.typingStats?.completedTests, 'Hours typing': d.typingStats?.timeTyping ? Math.round(d.typingStats.timeTyping / 3600) : undefined, 'Discord ID': d.discordId, Keyboard: d.details?.keyboard },
        ...handles({ 'X/Twitter': s.twitter, GitHub: s.github }),
        raw: { name: d.name, addedAt: d.addedAt, discordId: d.discordId, details: d.details },
      };
    },
  }),
  user({
    id: 'anilist',
    name: 'AniList',
    category: 'Entertainment',
    test: { positive: 'joshjoshjosh', negative: neg },
    async run({ query, http }) {
      if (!/^[a-z0-9]{2,20}$/i.test(query)) return null;
      const q = 'query($n:String){ User(name:$n){ id name about siteUrl createdAt updatedAt avatar{large} bannerImage statistics{anime{count minutesWatched} manga{count}} } }';
      const u = (await http.json('https://graphql.anilist.co', { needs: 'data.User', method: 'POST', body: { query: q, variables: { n: query } } }))?.data?.User;
      if (!u) return null;
      return {
        id: u.id,
        username: u.name,
        bio: stripHtml(u.about),
        picture_url: /default\.png$/.test(u.avatar?.large || '') ? undefined : u.avatar?.large,
        banner_url: u.bannerImage,
        profile_url: `https://anilist.co/user/${u.name}/`,
        creation_date: iso(u.createdAt),
        last_seen: iso(u.updatedAt),
        extra: { 'Anime watched': u.statistics?.anime?.count, 'Days watched': u.statistics?.anime?.minutesWatched ? Math.round(u.statistics.anime.minutesWatched / 1440) : undefined, 'Manga read': u.statistics?.manga?.count },
        raw: u,
      };
    },
  }),
  user({
    id: 'kitsu',
    name: 'Kitsu',
    category: 'Entertainment',
    test: { positive: 'vikhyat', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{3,40}$/.test(query)) return null;
      const row = (await http.search(`https://kitsu.app/api/edge/users?filter[slug]=${enc(query.toLowerCase())}`, { needs: 'data', headers: { accept: 'application/vnd.api+json' } }))?.data?.[0];
      const a = row?.attributes;
      if (!a) return null;
      return {
        id: row.id,
        username: a.slug || a.name,
        name: a.name !== a.slug ? a.name : undefined,
        bio: a.about,
        location: a.location,
        gender: ['male', 'female'].includes(a.gender) ? a.gender : undefined,
        picture_url: a.avatar?.large || a.avatar?.original,
        banner_url: a.coverImage?.large || a.coverImage?.original,
        profile_url: `https://kitsu.app/users/${a.slug || row.id}`,
        followers: a.followersCount,
        following: a.followingCount,
        creation_date: iso(a.createdAt),
        last_seen: iso(a.updatedAt),
        extra: { Birthday: a.birthday, Comments: a.commentsCount, Reviews: a.reviewsCount },
        raw: a,
      };
    },
  }),

  // ------------------------------------------------------------- maps, nature
  user({
    id: 'openstreetmap',
    name: 'OpenStreetMap',
    category: 'Maps',
    test: { positive: 'woodpeck', negative: neg },
    async run({ query, http }) {
      const d = await http.json(`https://api.openstreetmap.org/api/0.6/changesets.json?display_name=${enc(query)}&limit=100`, { needs: 'changesets', notFound: [400, 404] });
      if (!d) return null;
      const sets = d.changesets || [];
      const uid = sets[0]?.uid;
      const u = uid ? (await http.json(`https://api.openstreetmap.org/api/0.6/user/${uid}.json`).catch(() => null))?.user : null;
      const editors = unique(sets.map((s) => s.tags?.created_by?.split(' ')[0]));
      return {
        id: uid,
        username: u?.display_name || sets[0]?.user || query,
        bio: u?.description,
        picture_url: u?.img?.href,
        profile_url: `https://www.openstreetmap.org/user/${enc(u?.display_name || query)}`,
        creation_date: iso(u?.account_created),
        last_seen: iso(sets[0]?.created_at),
        extra: { Changesets: u?.changesets?.count, Editors: editors.slice(0, 5).join(', ') || undefined, Roles: (u?.roles || []).join(', ') || undefined },
        events: [sets[0] && { date: sets[0].created_at, title: 'Latest OpenStreetMap edit' }],
        raw: { user: u, recent: sets.slice(0, 5) },
      };
    },
  }),
  user({
    id: 'inaturalist',
    name: 'iNaturalist',
    category: 'Science',
    test: { positive: 'kueda', negative: neg },
    async run({ query, http }) {
      if (!/^[\w-]{3,40}$/.test(query)) return null;
      const d = await http.search(`https://api.inaturalist.org/v1/users/autocomplete?q=${enc(query)}&per_page=30`, { needs: 'results' });
      const u = (d?.results || []).find((x) => x.login?.toLowerCase() === query.toLowerCase());
      if (!u) return null;
      return {
        id: u.id,
        username: u.login,
        name: u.name,
        picture_url: u.icon_url?.replace('/medium.', '/large.'),
        profile_url: `https://www.inaturalist.org/people/${u.login}`,
        creation_date: iso(u.created_at),
        extra: { Observations: u.observations_count, Identifications: u.identifications_count, Species: u.species_count, ORCID: u.orcid?.split('/').pop() },
        links: [link('ORCID record', u.orcid)],
        raw: u,
      };
    },
  }),

  // ------------------------------------------------------------- page checks
  site({ id: 'patreon', name: 'Patreon', category: 'Creators', url: 'https://www.patreon.com/cw/{u}', pattern: /^\w{2,64}$/, nameFrom: /^(.*?) (?:on Patreon|is creating)/, notFoundText: /<title>\s*Removed \| Patreon/i, test: { positive: 'patreon' } }),
  site({ id: 'hashnode', name: 'Hashnode', category: 'Blogging', url: 'https://hashnode.com/@{u}', pattern: /^[\w-]{2,40}$/, notFoundText: /<title>\s*User not found/i, nameFrom: /^(.*?) \(@/, about: /^([\s\S]+?)\s*Read the latest articles by .+ on Hashnode\.?$/, test: { positive: 'hashnode' } }),
  site({ id: 'wordpressorg', name: 'WordPress.org', category: 'Development', url: 'https://profiles.wordpress.org/{u}/', pattern: /^[\w.-]{2,60}$/, nameFrom: /^(.*?) \(@/, test: { positive: 'matt' }, lower: true }),
  site({ id: 'speakerdeck', name: 'Speaker Deck', category: 'Presentations', url: 'https://speakerdeck.com/{u}', pattern: /^[\w-]{2,60}$/, nameFrom: /^(.*?) \(@/, test: { positive: 'holman' }, lower: true }),
  site({ id: 'issuu', name: 'Issuu', category: 'Presentations', url: 'https://issuu.com/{u}', pattern: /^[\w.-]{4,40}$/, nameFrom: /^(.*?) Publisher Publications/, about: ALL_TEXT, test: { positive: 'issuu' }, lower: true }),
  site({ id: 'flipboard', name: 'Flipboard', category: 'News', url: 'https://flipboard.com/@{u}', pattern: /^\w{2,30}$/, nameFrom: /^(.*?) \(@/, about: /^(?!Follow .+ to see stories)([\s\S]+)$/, test: { positive: 'flipboard' }, lower: true }),
  site({ id: 'exercism', name: 'Exercism', category: 'Development', url: 'https://exercism.org/profiles/{u}', pattern: /^[\w-]{2,40}$/, test: { positive: 'iHiD' } }),
  site({ id: 'codechef', name: 'CodeChef', category: 'Development', url: 'https://www.codechef.com/users/{u}', pattern: /^[\w.]{3,40}$/, face: false, test: { positive: 'gennady.korotkevich' } }),
  site({ id: 'atcoder', name: 'AtCoder', category: 'Development', url: 'https://atcoder.jp/users/{u}', pattern: /^\w{3,16}$/, face: false, test: { positive: 'tourist' } }),
  site({ id: 'pastebin', name: 'Pastebin', category: 'Development', url: 'https://pastebin.com/u/{u}', pattern: /^[\w-]{3,20}$/, face: false, test: { positive: 'jeremy' } }),
  site({ id: 'habr', name: 'Habr', category: 'Forums', url: 'https://habr.com/ru/users/{u}/', pattern: /^[\w-]{3,25}$/, nameFrom: /^(.*?) aka /, face: false, test: { positive: 'boomburum' } }),
  site({ id: 'disqus', name: 'Disqus', category: 'Forums', url: 'https://disqus.com/by/{u}/', pattern: /^[\w-]{3,40}$/, test: { positive: 'disqus' } }),
  site({ id: 'vk', name: 'VK', category: 'Social', url: 'https://vk.com/{u}', pattern: /^[a-z][\w.]{4,31}$/i, test: { positive: 'durov' } }),
  site({ id: 'musicbrainz', name: 'MusicBrainz', category: 'Music', url: 'https://musicbrainz.org/user/{u}', pattern: /^[\w .-]{2,64}$/, test: { positive: 'rob' } }),
  site({ id: 'calendly', name: 'Calendly', category: 'Productivity', url: 'https://calendly.com/{u}', pattern: /^[\w-]{3,50}$/, nameFrom: /^(?:Calendly - )?(.*)$/, about: /^(?!Welcome to my scheduling page)([\s\S]+)$/, test: { positive: 'calendly' }, lower: true }),
  site({ id: 'carrd', name: 'Carrd', category: 'Links', url: 'https://{u}.carrd.co/', pattern: /^[a-z0-9-]{3,32}$/i, nameFrom: /^(.*)$/, about: ALL_TEXT, test: { positive: 'ajlkn' }, lower: true }),
  site({ id: 'rumble', name: 'Rumble', category: 'Video', url: 'https://rumble.com/user/{u}', pattern: /^[\w-]{3,40}$/, test: { positive: 'rumble' } }),
];
