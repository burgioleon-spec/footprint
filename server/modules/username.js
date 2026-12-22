// Username lookups: public profile APIs and public profile pages.
import { Buffer } from 'node:buffer';
import { enc, iso, stripHtml, metaContent, decodeEntities, htmlTitle, nextData, parseCount, NEG_USERNAME, linksToPivots, socialPivot, unique, unreadable } from './util.js';
import { ALL_TEXT, site } from './site.js';
import { HttpError, describeStatus } from '../http.js';

const githubHeaders = (env) => ({
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
});

export default [
  {
    id: 'github',
    name: 'GitHub',
    category: 'Development',
    types: ['username'],
    test: { positive: 'octocat', negative: NEG_USERNAME },
    async run({ query, http, env }) {
      if (!/^[A-Za-z0-9-]{1,39}$/.test(query)) return null;
      const u = await http.json(`https://api.github.com/users/${enc(query)}`, { needs: 'login', headers: githubHeaders(env) });
      if (!u || !u.login) return null;
      return {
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
        following: u.following,
        creation_date: iso(u.created_at),
        extra: { Company: u.company, 'Public repos': u.public_repos, 'Public gists': u.public_gists, 'X/Twitter': u.twitter_username, 'Account type': u.type, Hireable: u.hireable, Updated: iso(u.updated_at) },
        tags: [u.type === 'Organization' && 'Organization', u.site_admin && 'GitHub staff'],
        pivots: [u.twitter_username && { type: 'username', value: u.twitter_username, label: 'X/Twitter handle' }],
        events: [u.updated_at && { date: u.updated_at, title: 'GitHub profile updated' }],
        raw: u,
      };
    },
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    category: 'Development',
    types: ['username'],
    test: { positive: 'gitlab-bot', negative: NEG_USERNAME },
    async run({ query, http }) {
      const list = await http.search(`https://gitlab.com/api/v4/users?username=${enc(query)}`, { needs: Array });
      if (!Array.isArray(list) || !list.length) return null;
      let d = list[0];
      try {
        d = { ...d, ...((await http.json(`https://gitlab.com/api/v4/users/${d.id}`)) || {}) };
      } catch {
        /* basic record is enough */
      }
      return {
        id: d.id,
        username: d.username,
        name: d.name,
        picture_url: d.avatar_url,
        profile_url: d.web_url,
        bio: d.bio,
        location: d.location,
        website: d.website_url,
        email: d.public_email,
        followers: d.followers,
        following: d.following,
        creation_date: iso(d.created_at),
        extra: { State: d.state, Organization: d.organization, 'Job title': d.job_title, Pronouns: d.pronouns, Bot: d.bot, LinkedIn: d.linkedin, 'X/Twitter': d.twitter, Discord: d.discord, 'Local time': d.local_time },
        tags: [d.bot && 'Bot', d.state && d.state !== 'active' && d.state],
        pivots: [d.twitter && { type: 'username', value: d.twitter, label: 'X/Twitter handle' }],
        raw: d,
      };
    },
  },
  {
    id: 'reddit',
    name: 'Reddit',
    category: 'Social',
    types: ['username'],
    requires: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'],
    test: { positive: 'reddit', negative: NEG_USERNAME },
    async run({ query, http, env }) {
      if (!/^[\w-]{3,20}$/.test(query)) return null;
      const token = await redditToken(http, env);
      const r = await http.json(`https://oauth.reddit.com/user/${enc(query)}/about?raw_json=1`, { needs: 'data.name', headers: { authorization: `Bearer ${token}` } });
      const d = r?.data;
      if (!d || !d.name) return null;
      const sub = d.subreddit || {};
      return {
        id: d.id,
        username: d.name,
        name: sub.title || undefined,
        picture_url: (d.snoovatar_img || d.icon_img || '').split('?')[0] || undefined,
        banner_url: (sub.banner_img || '').split('?')[0] || undefined,
        profile_url: `https://www.reddit.com/user/${d.name}`,
        bio: sub.public_description,
        creation_date: iso(d.created_utc),
        verified: d.verified,
        premium: d.is_gold,
        extra: { 'Total karma': d.total_karma, 'Post karma': d.link_karma, 'Comment karma': d.comment_karma, Employee: d.is_employee, Moderator: d.is_mod, 'Verified email': d.has_verified_email, 'Adult profile': sub.over_18 },
        tags: [d.is_suspended && 'Suspended', d.is_employee && 'Reddit employee', d.is_mod && 'Moderator'],
        raw: d,
      };
    },
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    category: 'Forums',
    types: ['username'],
    test: { positive: 'whoishiring', negative: NEG_USERNAME },
    async run({ query, http }) {
      const d = await http.json(`https://hacker-news.firebaseio.com/v0/user/${enc(query)}.json`, { needs: 'id' });
      if (!d || !d.id) return null;
      return {
        id: d.id,
        username: d.id,
        profile_url: `https://news.ycombinator.com/user?id=${enc(d.id)}`,
        bio: stripHtml(d.about),
        creation_date: iso(d.created),
        extra: { Karma: d.karma, Submissions: d.submitted?.length },
        raw: { ...d, submitted: d.submitted?.slice(0, 25) },
      };
    },
  },
  {
    id: 'keybase',
    name: 'Keybase',
    category: 'Identity',
    types: ['username'],
    test: { positive: 'chris', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[a-z0-9_]{2,16}$/i.test(query)) return null;
      const r = await http.search(`https://keybase.io/_/api/1.0/user/lookup.json?usernames=${enc(query.toLowerCase())}`, { needs: 'status.code' });
      if (!r || (r.status && r.status.code !== 0)) {
        if (r?.status?.name === 'NOT_FOUND' || r?.status?.code === 205 || !r) return null;
        throw new Error(r.status.desc || 'Keybase lookup failed');
      }
      const t = r.them?.[0];
      if (!t) return null;
      const proofs = t.proofs_summary?.all || [];
      const pivots = proofs
        .map((p) => {
          if (['twitter', 'github', 'reddit', 'hackernews', 'mastodon'].includes(p.proof_type)) return { type: 'username', value: p.nametag, label: p.proof_type };
          if (['dns', 'generic_web_site'].includes(p.proof_type)) return { type: 'domain', value: p.nametag.replace(/^https?:\/\//, ''), label: 'Website proof' };
          return null;
        })
        .filter(Boolean);
      const crypto = Object.entries(t.cryptocurrency_addresses || {}).flatMap(([coin, arr]) => (arr || []).map((a) => ({ type: 'wallet', value: a.address, label: coin })));
      return {
        id: t.id,
        username: t.basics?.username,
        name: t.profile?.full_name,
        bio: t.profile?.bio,
        location: t.profile?.location,
        picture_url: t.pictures?.primary?.url,
        profile_url: `https://keybase.io/${t.basics?.username}`,
        creation_date: iso(t.basics?.ctime),
        extra: { 'Linked proofs': proofs.map((p) => `${p.proof_type}: ${p.nametag}`).join(', ') || undefined, Devices: Object.keys(t.devices || {}).length || undefined },
        tags: unique(proofs.map((p) => p.proof_type)),
        links: proofs.map((p) => ({ label: `${p.proof_type}: ${p.nametag}`, url: p.service_url })),
        pivots: [...pivots, ...crypto],
        events: [t.basics?.mtime && { date: iso(t.basics.mtime), title: 'Keybase profile updated' }],
        raw: { basics: t.basics, profile: t.profile, proofs },
      };
    },
  },
  {
    id: 'chesscom',
    name: 'Chess.com',
    category: 'Gaming',
    types: ['username'],
    test: { positive: 'hikaru', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{3,25}$/.test(query)) return null;
      const d = await http.json(`https://api.chess.com/pub/player/${enc(query.toLowerCase())}`, { needs: 'username', notFound: [404, 410] });
      if (!d || !d.username) return null;
      return {
        id: d.player_id,
        username: d.username,
        name: d.name,
        picture_url: d.avatar,
        profile_url: d.url,
        location: d.location,
        followers: d.followers,
        creation_date: iso(d.joined),
        last_seen: iso(d.last_online),
        verified: d.verified,
        premium: d.status ? !['basic', 'closed'].includes(d.status) && !d.status.startsWith('closed') : undefined,
        extra: { Country: d.country?.split('/').pop(), Status: d.status, Title: d.title, League: d.league, Streamer: d.is_streamer, Twitch: d.twitch_url },
        tags: [d.title, d.is_streamer && 'Streamer', d.status?.startsWith('closed') && 'Closed account'],
        raw: d,
      };
    },
  },
  {
    id: 'lichess',
    name: 'Lichess',
    category: 'Gaming',
    types: ['username'],
    test: { positive: 'lichess', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,30}$/.test(query)) return null;
      const d = await http.json(`https://lichess.org/api/user/${enc(query)}`, { needs: 'id' });
      if (!d || !d.id) return null;
      const p = d.profile || {};
      const realName = [p.firstName, p.lastName].filter(Boolean).join(' ') || p.realName;
      const links = (p.links || '')
        .split(/\s+/)
        .filter((l) => /^https?:\/\//.test(l))
        .map((url) => ({ label: url, url }));
      return {
        id: d.id,
        username: d.username,
        name: realName || undefined,
        bio: p.bio,
        location: p.location,
        profile_url: d.url || `https://lichess.org/@/${d.username}`,
        creation_date: iso(d.createdAt),
        last_seen: iso(d.seenAt),
        verified: d.verified,
        premium: d.patron,
        extra: { Country: p.flag || p.country, 'FIDE rating': p.fideRating, Title: d.title, Games: d.count?.all, 'Play time (hours)': d.playTime ? Math.round(d.playTime.total / 3600) : undefined, Closed: d.disabled, 'ToS violation': d.tosViolation },
        tags: [d.title, d.patron && 'Patron', d.disabled && 'Closed account', d.tosViolation && 'ToS violation'],
        links,
        pivots: linksToPivots(links),
        raw: d,
      };
    },
  },
  {
    id: 'dockerhub',
    name: 'Docker Hub',
    category: 'Development',
    types: ['username'],
    test: { positive: 'bitnami', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[a-z0-9]{2,30}$/i.test(query)) return null;
      const name = query.toLowerCase();
      const d = await http.json(`https://hub.docker.com/v2/users/${enc(name)}/`, { needs: 'id', notFound: [404, 400] });
      if (d && d.username) {
        return {
          id: d.id,
          username: d.username,
          name: d.full_name,
          location: d.location,
          website: d.profile_url,
          picture_url: d.gravatar_url,
          profile_url: `https://hub.docker.com/u/${d.username}`,
          creation_date: iso(d.date_joined),
          extra: { Company: d.company, Type: d.type },
          raw: d,
        };
      }
      const o = await http.json(`https://hub.docker.com/v2/orgs/${enc(name)}/`, { needs: 'orgname', notFound: [404, 400] });
      if (!o || !o.orgname) return null;
      return {
        id: o.id,
        username: o.orgname,
        name: o.full_name,
        location: o.location,
        website: o.profile_url,
        picture_url: o.gravatar_url,
        profile_url: `https://hub.docker.com/u/${o.orgname}`,
        creation_date: iso(o.date_joined),
        extra: { Company: o.company, Type: 'Organization' },
        tags: ['Organization'],
        raw: o,
      };
    },
  },
  {
    id: 'devto',
    name: 'DEV Community',
    category: 'Development',
    types: ['username'],
    test: { positive: 'ben', negative: NEG_USERNAME },
    async run({ query, http }) {
      const d = await http.json(`https://dev.to/api/users/by_username?url=${enc(query)}`, { needs: 'username' });
      if (!d || !d.username) return null;
      return {
        id: d.id,
        username: d.username,
        name: d.name,
        bio: d.summary,
        location: d.location,
        website: d.website_url,
        picture_url: d.profile_image,
        profile_url: `https://dev.to/${d.username}`,
        creation_date: iso(d.joined_at),
        extra: { 'X/Twitter': d.twitter_username, GitHub: d.github_username },
        pivots: [d.twitter_username && { type: 'username', value: d.twitter_username, label: 'X/Twitter handle' }, d.github_username && { type: 'username', value: d.github_username, label: 'GitHub username' }],
        raw: d,
      };
    },
  },
  {
    id: 'codeforces',
    name: 'Codeforces',
    category: 'Development',
    types: ['username'],
    test: { positive: 'tourist', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.-]{3,24}$/.test(query)) return null;
      const r = await http.json(`https://codeforces.com/api/user.info?handles=${enc(query)}`, { needs: 'result', notFound: [400], says: /not found/i });
      if (!r || r.status !== 'OK' || !r.result?.length) return null;
      const d = r.result[0];
      return {
        username: d.handle,
        name: [d.firstName, d.lastName].filter(Boolean).join(' ') || undefined,
        location: [d.city, d.country].filter(Boolean).join(', ') || undefined,
        picture_url: d.titlePhoto,
        profile_url: `https://codeforces.com/profile/${d.handle}`,
        followers: d.friendOfCount,
        creation_date: iso(d.registrationTimeSeconds),
        last_seen: iso(d.lastOnlineTimeSeconds),
        extra: { Rating: d.rating, 'Max rating': d.maxRating, Rank: d.rank, Organization: d.organization, Contribution: d.contribution },
        tags: [d.rank],
        raw: d,
      };
    },
  },
  {
    id: 'bluesky',
    name: 'Bluesky',
    category: 'Social',
    types: ['username'],
    test: { positive: 'bsky.app', negative: NEG_USERNAME },
    async run({ query, http }) {
      const actor = query.includes('.') ? query.toLowerCase() : `${query.toLowerCase()}.bsky.social`;
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(actor)) return null;
      const d = await http.json(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${enc(actor)}`, { needs: 'did', notFound: [400, 404], says: /not found|valid did/i });
      if (!d || !d.did) return null;
      // Some people ask Bluesky not to show their profile to signed-out visitors, so only say that it exists.
      if ((d.labels || []).some((l) => l.val === '!no-unauthenticated')) {
        return { username: d.handle, profile_url: `https://bsky.app/profile/${d.handle}`, extra: { Note: 'This person asks Bluesky to show their profile to signed-in visitors only, so the details are left out.' }, raw: { handle: d.handle } };
      }
      return {
        id: d.did,
        username: d.handle,
        name: d.displayName,
        bio: d.description,
        picture_url: d.avatar,
        banner_url: d.banner,
        profile_url: `https://bsky.app/profile/${d.handle}`,
        followers: d.followersCount,
        following: d.followsCount,
        creation_date: iso(d.createdAt),
        extra: { Posts: d.postsCount, DID: d.did },
        tags: (d.labels || []).map((l) => l.val),
        raw: d,
      };
    },
  },
  {
    id: 'mastodon',
    name: 'Mastodon',
    category: 'Social',
    types: ['username'],
    test: { positive: 'Gargron', negative: NEG_USERNAME },
    async run({ query, http }) {
      const fq = query.match(/^@?([\w.-]+)@([\w.-]+\.[a-z]{2,})$/i);
      const instances = ['mastodon.social', 'mstdn.social', 'mastodon.online', 'infosec.exchange', 'fosstodon.org', 'hachyderm.io', 'mas.to'];
      const targets = fq ? [[fq[2].toLowerCase(), fq[1]]] : instances.map((i) => [i, query]);
      if (!fq && !/^\w{1,30}$/.test(query)) return null;
      const silent = [];
      const found = (
        await Promise.all(
          targets.map(async ([inst, user]) => {
            try {
              const d = await http.json(`https://${inst}/api/v1/accounts/lookup?acct=${enc(user)}`, { needs: 'id', notFound: [404, 410], timeout: 10000 });
              return d && d.id && !String(d.acct || '').includes('@') ? { inst, d } : null;
            } catch {
              silent.push(inst);
              return null;
            }
          }),
        )
      ).filter(Boolean);
      if (!found.length) {
        if (silent.length) throw new Error(`${silent.length < targets.length ? 'Not found on the servers that answered. ' : ''}No answer from ${silent.join(', ')}`);
        return null;
      }
      return found.map(({ inst, d }) => ({
        id: d.id,
        username: `${d.username}@${inst}`,
        name: d.display_name,
        bio: stripHtml(d.note),
        picture_url: d.avatar,
        banner_url: d.header,
        profile_url: d.url,
        followers: d.followers_count,
        following: d.following_count,
        creation_date: iso(d.created_at),
        last_seen: iso(d.last_status_at),
        private: d.locked,
        extra: { Instance: inst, Posts: d.statuses_count, Bot: d.bot, ...Object.fromEntries((d.fields || []).slice(0, 6).map((f) => [stripHtml(f.name) || 'Field', stripHtml(f.value)])) },
        tags: [inst, d.bot && 'Bot', d.locked && 'Locked'],
        links: (d.fields || []).map((f) => ({ label: stripHtml(f.name), url: (f.value.match(/href="([^"]+)"/) || [])[1] })).filter((l) => l.url),
        pivots: (d.fields || []).map((f) => socialPivot((f.value.match(/href="([^"]+)"/) || [])[1])).filter(Boolean),
        raw: d,
      }));
    },
  },
  {
    id: 'telegram',
    name: 'Telegram',
    category: 'Messaging',
    types: ['username'],
    test: { positive: 'telegram', negative: NEG_USERNAME },
    async run({ query, http }) {
      const u = query.replace(/^@/, '');
      if (!/^[a-zA-Z][\w]{3,31}$/.test(u)) return null;
      const r = await http.text(`https://t.me/${enc(u)}`, { browser: true });
      if (!r) return null;
      const html = r.text;
      const title = html.match(/<div class="tgme_page_title"[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/)?.[1];
      if (!title && !/^Telegram:/.test(htmlTitle(html) || '')) throw unreadable();
      if (!title) return null;
      const extra = stripHtml(html.match(/<div class="tgme_page_extra">([\s\S]*?)<\/div>/)?.[1]);
      const desc = stripHtml(html.match(/<div class="tgme_page_description[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1]);
      const img = html.match(/<img class="tgme_page_photo_image" src="([^"]+)"/)?.[1];
      const kind = /subscriber/i.test(extra || '') ? 'Channel' : /member/i.test(extra || '') ? 'Group' : /bot/i.test(u) && /BotFather|bot/i.test(desc || '') ? 'Bot' : 'User';
      return {
        username: u,
        name: stripHtml(title),
        bio: desc,
        picture_url: img,
        profile_url: `https://t.me/${u}`,
        followers: kind !== 'User' ? parseCount(extra) : undefined,
        extra: { Type: kind, Details: extra },
        tags: [kind],
        raw: { title: stripHtml(title), extra, description: desc },
      };
    },
  },
  {
    id: 'steam',
    name: 'Steam',
    category: 'Gaming',
    types: ['username'],
    test: { positive: 'gabelogannewell', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,32}$/.test(query)) return null;
      const r = await http.text(`https://steamcommunity.com/id/${enc(query)}/?xml=1`);
      if (!r) return null;
      const x = r.text;
      if (/<error>/i.test(x)) return null;
      if (!/<steamID64>/.test(x)) throw unreadable();
      const tag = (n) => {
        const m = x.match(new RegExp(`<${n}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${n}>`));
        return m ? decodeEntities(m[1]).trim() || undefined : undefined;
      };
      const custom = tag('customURL') || query;
      return {
        id: tag('steamID64'),
        username: custom,
        name: tag('realname'),
        picture_url: tag('avatarFull'),
        profile_url: `https://steamcommunity.com/id/${custom}`,
        location: tag('location'),
        bio: stripHtml(tag('summary')),
        creation_date: iso(tag('memberSince')),
        private: tag('privacyState') ? tag('privacyState') !== 'public' : undefined,
        extra: { 'Display name': tag('steamID'), 'Online state': tag('onlineState'), Status: stripHtml(tag('stateMessage')), 'VAC banned': tag('vacBanned') === '1', 'Trade ban': tag('tradeBanState'), 'Limited account': tag('isLimitedAccount') === '1', Headline: tag('headline'), 'Steam ID': tag('steamID64') },
        tags: [tag('vacBanned') === '1' && 'VAC banned'],
        raw: { xml: x.slice(0, 5000) },
      };
    },
  },
  {
    id: 'youtube',
    name: 'YouTube',
    category: 'Video',
    types: ['username'],
    test: { positive: 'YouTube', negative: NEG_USERNAME },
    async run({ query, http }) {
      const u = query.replace(/^@/, '');
      if (!/^[\w.-]{3,30}$/.test(u)) return null;
      const r = await http.text(`https://www.youtube.com/@${enc(u)}`, { browser: true });
      if (!r) return null;
      if (/consent\.(youtube|google)\./.test(r.url)) throw new Error('YouTube showed a consent page, so the channel could not be checked');
      const html = r.text;
      const channelId = html.match(/"(?:externalId|channelId)":"(UC[\w-]{22})"/)?.[1] || html.match(/<meta itemprop="identifier" content="(UC[\w-]{22})"/)?.[1];
      if (!channelId) throw unreadable();
      const subs = html.match(/"subscriberCountText":\{[^}]*?"simpleText":"([^"]+)"/)?.[1] || html.match(/"content":"([\d.,]+[KMB]?) subscribers"/)?.[1] || html.match(/([\d.,]+[KMB]?) subscribers/)?.[1];
      return {
        id: channelId,
        username: `@${u}`,
        name: metaContent(html, 'og:title'),
        bio: metaContent(html, 'og:description'),
        picture_url: metaContent(html, 'og:image'),
        profile_url: `https://www.youtube.com/@${u}`,
        followers: parseCount(subs),
        extra: { 'Channel ID': channelId, Subscribers: subs },
        raw: { channelId, subscribers: subs },
      };
    },
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    category: 'Music',
    types: ['username'],
    test: { positive: 'soundcloud', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const r = await http.text(`https://soundcloud.com/${enc(query.toLowerCase())}`, { browser: true });
      if (!r) return null;
      const hyd = r.text.match(/window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);\s*<\/script>/)?.[1];
      if (!hyd) throw unreadable();
      let user;
      try {
        user = JSON.parse(hyd).find((e) => e.hydratable === 'user')?.data;
      } catch {
        throw unreadable();
      }
      if (!user) return null;
      return {
        id: user.id,
        username: user.permalink,
        name: user.full_name || user.username,
        picture_url: user.avatar_url?.replace('-large', '-t500x500'),
        banner_url: user.visuals?.visuals?.[0]?.visual_url,
        profile_url: user.permalink_url,
        bio: user.description,
        location: [user.city, user.country_code].filter(Boolean).join(', ') || undefined,
        followers: user.followers_count,
        following: user.followings_count,
        creation_date: iso(user.created_at),
        verified: user.verified,
        extra: { 'Display name': user.username, Tracks: user.track_count, Playlists: user.playlist_count, Likes: user.likes_count, Reposts: user.reposts_count },
        raw: user,
      };
    },
  },
  {
    id: 'linktree',
    name: 'Linktree',
    category: 'Links',
    types: ['username'],
    test: { positive: 'linktree', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.]{2,30}$/.test(query)) return null;
      const r = await http.text(`https://linktr.ee/${enc(query)}`, { browser: true });
      if (!r) return null;
      const data = nextData(r.text);
      if (!data) throw unreadable();
      const pp = data.props?.pageProps;
      const acc = pp?.account;
      if (!acc || !acc.username) return null;
      const links = (pp.links || acc.links || []).filter((l) => l && l.url).map((l) => ({ label: l.title || l.url, url: l.url }));
      const socials = (pp.socialLinks || acc.socialLinks || []).filter((l) => l && l.url).map((l) => ({ label: l.type || l.url, url: l.url }));
      return {
        id: acc.id,
        username: acc.username,
        name: acc.pageTitle || acc.username,
        bio: acc.description,
        picture_url: acc.profilePictureUrl,
        profile_url: `https://linktr.ee/${acc.username}`,
        creation_date: iso(acc.createdAt),
        verified: acc.isVerified,
        extra: { Links: links.length, 'Social links': socials.length || undefined },
        links: [...socials, ...links],
        pivots: linksToPivots([...socials, ...links]),
        raw: { account: { id: acc.id, username: acc.username, pageTitle: acc.pageTitle, description: acc.description, createdAt: acc.createdAt }, links, socials },
      };
    },
  },
  {
    id: 'pypi',
    name: 'PyPI',
    category: 'Development',
    types: ['username'],
    test: { positive: 'dstufft' }, // for a name that nobody uses, PyPI asks for a human check
    async run({ query, http }) {
      if (!/^[\w.-]{2,50}$/.test(query)) return null;
      let r;
      try {
        r = await http.text(`https://pypi.org/user/${enc(query)}/`, { browser: true });
      } catch (err) {
        // Most profile pages come with a human check. PyPI's official interface still lists the packages.
        const names = await pypiPackages(query, http);
        if (!names.length) throw new Error(`${err.message}. PyPI lists no packages by this name`);
        return { username: query, profile_url: `https://pypi.org/user/${query}/`, extra: { Projects: names.length, 'Project names': names.slice(0, 15).join(', ') }, raw: { projects: names } };
      }
      if (!r) return null;
      if (!/author-profile/.test(r.text)) throw unreadable();
      const html = r.text;
      const name = stripHtml(html.match(/<h1 class="author-profile__name">([\s\S]*?)<\/h1>/)?.[1]);
      const joined = html.match(/<time[^>]*datetime="([^"]+)"/)?.[1];
      const avatar = html.match(/<img[^>]*src="([^"]+)"[^>]*alt="Avatar for/i)?.[1] || html.match(/<img[^>]*alt="Avatar for[^"]*"[^>]*src="([^"]+)"/i)?.[1];
      const projects = [...html.matchAll(/<h3 class="package-snippet__title">([\s\S]*?)<\/h3>/g)].map((m) => stripHtml(m[1]));
      return {
        username: query,
        name: name && name !== query ? name : undefined,
        picture_url: avatar,
        profile_url: `https://pypi.org/user/${query}/`,
        creation_date: iso(joined),
        extra: { Projects: projects.length, 'Project names': projects.slice(0, 15).join(', ') || undefined },
        raw: { projects },
      };
    },
  },
  {
    id: 'npm',
    name: 'npm',
    category: 'Development',
    types: ['username'],
    test: { positive: 'sindresorhus', negative: NEG_USERNAME },
    async run({ query, http }) {
      const u = query.toLowerCase();
      if (!/^[a-z0-9._-]{1,214}$/.test(u)) return null;
      const r = await http.search(`https://registry.npmjs.org/-/v1/search?text=maintainer:${enc(u)}&size=25`, { needs: 'total' });
      if (!r || !r.total) return null;
      const pkgs = r.objects.map((o) => o.package);
      const people = pkgs.flatMap((p) => [...(p.maintainers || []), p.publisher].filter(Boolean)).filter((m) => m.username?.toLowerCase() === u);
      if (!people.length) return null;
      const emails = unique(people.map((m) => m.email?.toLowerCase()));
      const dates = pkgs.map((p) => p.date).filter(Boolean).sort();
      return {
        username: u,
        email: emails.join(', ') || undefined,
        profile_url: `https://www.npmjs.com/~${u}`,
        last_seen: iso(dates[dates.length - 1]),
        extra: { Packages: r.total, 'Recent packages': pkgs.slice(0, 12).map((p) => p.name).join(', ') },
        raw: { total: r.total, packages: pkgs.slice(0, 25).map((p) => ({ name: p.name, version: p.version, date: p.date, links: p.links })) },
      };
    },
  },
  {
    id: 'wikipedia',
    name: 'Wikipedia',
    category: 'Wiki',
    types: ['username'],
    test: { positive: 'Jimbo_Wales', negative: NEG_USERNAME },
    async run({ query, http }) {
      const r = await http.search(`https://en.wikipedia.org/w/api.php?action=query&list=users|usercontribs&ususers=${enc(query)}&ucuser=${enc(query)}&uclimit=1&usprop=editcount|registration|gender|groups|blockinfo&format=json&formatversion=2`, { needs: 'query.users', notFound: [404, 400] });
      const u = r?.query?.users?.[0];
      if (!u || u.missing || u.invalid) return null;
      const last = r.query.usercontribs?.[0];
      const g = (await http.json(`https://meta.wikimedia.org/w/api.php?action=query&meta=globaluserinfo&guiuser=${enc(u.name)}&guiprop=editcount|merged&format=json&formatversion=2`).catch(() => null))?.query?.globaluserinfo;
      const wikis = (g?.merged || []).filter((w) => w.editcount > 0).sort((a, b) => b.editcount - a.editcount);
      return {
        id: u.userid,
        username: u.name,
        profile_url: `https://en.wikipedia.org/wiki/User:${enc(u.name.replace(/ /g, '_'))}`,
        gender: u.gender && u.gender !== 'unknown' ? u.gender : undefined,
        creation_date: iso(u.registration),
        last_seen: iso(last?.timestamp),
        extra: { Edits: u.editcount, Groups: (u.groups || []).filter((g) => g !== '*' && g !== 'user').join(', ') || undefined, Blocked: u.blockid ? true : undefined, 'Last edited page': last?.title, 'Home wiki': g?.home, 'Edits on all Wikimedia wikis': g?.editcount, 'Most active wikis': wikis.slice(0, 6).map((w) => `${w.wiki} (${w.editcount})`).join(', ') || undefined },
        tags: [u.blockid && 'Blocked'],
        raw: { user: u, lastContribution: last, wikis: wikis.slice(0, 30).map((w) => ({ wiki: w.wiki, edits: w.editcount, registered: w.registration || w.timestamp })) },
      };
    },
  },
  {
    id: 'myanimelist',
    name: 'MyAnimeList',
    category: 'Entertainment',
    types: ['username'],
    test: { positive: 'Xinil', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,16}$/.test(query)) return null;
      let r;
      try {
        r = await http.json(`https://api.jikan.moe/v4/users/${enc(query)}/full`, { needs: 'data.username', notFound: [404, 400], timeout: 5000 });
      } catch {
        return malPage(query, http);
      }
      const d = r?.data;
      if (!d || !d.username) return null;
      return {
        id: d.mal_id,
        username: d.username,
        picture_url: d.images?.jpg?.image_url,
        profile_url: d.url,
        gender: d.gender,
        location: d.location,
        creation_date: iso(d.joined),
        last_seen: iso(d.last_online),
        extra: { Birthday: d.birthday?.slice(0, 10), 'Anime entries': d.statistics?.anime?.total_entries, 'Manga entries': d.statistics?.manga?.total_entries },
        links: (d.external || []).map((e) => ({ label: e.name, url: e.url })),
        pivots: linksToPivots((d.external || []).map((e) => ({ url: e.url }))),
        raw: d,
      };
    },
  },
  {
    id: 'roblox',
    name: 'Roblox',
    category: 'Gaming',
    types: ['username'],
    test: { positive: 'Roblox', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^\w{3,20}$/.test(query)) return null;
      const r = await http.search('https://users.roblox.com/v1/usernames/users', { needs: 'data', method: 'POST', body: { usernames: [query], excludeBannedUsers: false } });
      const u = r?.data?.[0];
      if (!u) return null;
      const [d, thumb, followers] = await Promise.all([
        http.json(`https://users.roblox.com/v1/users/${u.id}`).catch(() => null),
        http.json(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${u.id}&size=420x420&format=Png`).catch(() => null),
        http.json(`https://friends.roblox.com/v1/users/${u.id}/followers/count`).catch(() => null),
      ]);
      return {
        id: u.id,
        username: u.name,
        name: u.displayName,
        bio: d?.description,
        picture_url: thumb?.data?.[0]?.imageUrl,
        profile_url: `https://www.roblox.com/users/${u.id}/profile`,
        creation_date: iso(d?.created),
        verified: d?.hasVerifiedBadge,
        followers: followers?.count,
        extra: { Banned: d?.isBanned },
        tags: [d?.isBanned && 'Banned'],
        raw: { ...u, ...(d || {}) },
      };
    },
  },
  {
    id: 'minecraft',
    name: 'Minecraft',
    category: 'Gaming',
    types: ['username'],
    test: { positive: 'Notch', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^\w{3,16}$/.test(query)) return null;
      const d = await http.json(`https://api.minecraftservices.com/minecraft/profile/lookup/name/${enc(query)}`, { needs: 'id', notFound: [404, 204, 400] });
      if (!d || !d.id) return null;
      return {
        id: d.id,
        username: d.name,
        picture_url: `https://mc-heads.net/avatar/${d.id}/256`,
        profile_url: `https://namemc.com/profile/${d.id}`,
        extra: { UUID: d.id },
        raw: d,
      };
    },
  },
  {
    id: 'speedrun',
    name: 'Speedrun.com',
    category: 'Gaming',
    types: ['username'],
    test: { positive: 'Cheese05', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.-]{2,30}$/.test(query)) return null;
      const r = await http.json(`https://www.speedrun.com/api/v1/users/${enc(query)}`, { needs: 'data.id', notFound: [404, 400] });
      const d = r?.data;
      if (!d || !d.id) return null;
      const links = ['twitch', 'hitbox', 'youtube', 'twitter', 'speedrunslive'].map((k) => d[k]?.uri && { label: k, url: d[k].uri }).filter(Boolean);
      return {
        id: d.id,
        username: d.names?.international,
        name: d.names?.japanese || undefined,
        profile_url: d.weblink,
        creation_date: iso(d.signup),
        location: [d.location?.region?.names?.international, d.location?.country?.names?.international].filter(Boolean).join(', ') || undefined,
        picture_url: d.assets?.image?.uri,
        extra: { Pronouns: d.pronouns?.join?.(', ') || d.pronouns, Role: d.role },
        links,
        pivots: linksToPivots(links),
        raw: d,
      };
    },
  },
  {
    id: 'medium',
    name: 'Medium',
    category: 'Blogging',
    types: ['username'],
    test: { positive: 'Medium', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.-]{1,40}$/.test(query)) return null;
      const r = await http.text(`https://medium.com/feed/@${enc(query)}`, { browser: true });
      if (!r) return null;
      if (!/<rss/i.test(r.text)) throw unreadable();
      const x = r.text;
      const title = decodeEntities(x.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/)?.[1] || x.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
      const items = [...x.matchAll(/<item>[\s\S]*?<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>[\s\S]*?<pubDate>([^<]+)<\/pubDate>/g)];
      return {
        username: `@${query}`,
        name: title.replace(/^Stories by /, '').replace(/ on Medium$/, '') || undefined,
        picture_url: x.match(/<image>\s*<url>([\s\S]*?)<\/url>/)?.[1],
        profile_url: `https://medium.com/@${query}`,
        last_seen: iso(items[0]?.[2]),
        extra: { 'Recent posts': items.length, 'Latest post': items[0]?.[1] },
        events: items.slice(0, 5).map((m) => ({ date: iso(m[2]), title: `Medium post: ${m[1]}` })),
        raw: { title, posts: items.slice(0, 10).map((m) => ({ title: m[1], date: m[2] })) },
      };
    },
  },
  {
    id: 'substack',
    name: 'Substack',
    category: 'Blogging',
    types: ['username'],
    test: { positive: 'hamish', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const d = await http.json(`https://substack.com/api/v1/user/${enc(query)}/public_profile`, { needs: 'id', notFound: [404, 400] , browser: true });
      if (!d || !d.id) return null;
      const pubs = (d.publicationUsers || []).map((p) => p.publication).filter(Boolean);
      return {
        id: d.id,
        username: d.handle,
        name: d.name,
        bio: d.bio,
        picture_url: d.photo_url,
        profile_url: `https://substack.com/@${d.handle}`,
        extra: { Publications: pubs.map((p) => p.name).join(', ') || undefined, Subscriptions: d.subscriptions?.length },
        links: pubs.map((p) => ({ label: p.name, url: p.custom_domain ? `https://${p.custom_domain}` : `https://${p.subdomain}.substack.com` })),
        raw: { id: d.id, name: d.name, handle: d.handle, bio: d.bio, publications: pubs.map((p) => ({ name: p.name, subdomain: p.subdomain, custom_domain: p.custom_domain })) },
      };
    },
  },
  {
    id: 'leetcode',
    name: 'LeetCode',
    category: 'Development',
    types: ['username'],
    test: { positive: 'lee215', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{3,30}$/.test(query)) return null;
      const q = 'query u($username: String!) { matchedUser(username: $username) { username profile { realName userAvatar aboutMe countryName company school websites ranking reputation } submitStats { acSubmissionNum { difficulty count } } } }';
      const r = await http.search('https://leetcode.com/graphql', { needs: 'data', method: 'POST', body: { query: q, variables: { username: query } }, headers: { referer: 'https://leetcode.com/' }, browser: true });
      const u = r.data?.matchedUser;
      const problem = r.errors?.[0]?.message;
      if (!u && problem && !/does not exist/i.test(problem)) throw new Error(`LeetCode reported a problem: ${problem}`);
      if (!u) return null;
      const p = u.profile || {};
      const solved = (u.submitStats?.acSubmissionNum || []).find((s) => s.difficulty === 'All')?.count;
      return {
        username: u.username,
        name: p.realName && p.realName !== u.username ? p.realName : undefined,
        picture_url: p.userAvatar,
        bio: p.aboutMe,
        location: p.countryName,
        website: p.websites?.[0],
        profile_url: `https://leetcode.com/u/${u.username}/`,
        extra: { Company: p.company, School: p.school, Ranking: p.ranking, Reputation: p.reputation, 'Problems solved': solved },
        links: (p.websites || []).map((w) => ({ label: w, url: w })),
        raw: u,
      };
    },
  },
  {
    id: 'codeberg',
    name: 'Codeberg',
    category: 'Development',
    types: ['username'],
    test: { positive: 'forgejo', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.-]{1,40}$/.test(query)) return null;
      const d = await http.json(`https://codeberg.org/api/v1/users/${enc(query)}`, { needs: 'login' });
      if (!d || !d.login) return null;
      return {
        id: d.id,
        username: d.login,
        name: d.full_name,
        picture_url: d.avatar_url,
        profile_url: `https://codeberg.org/${d.login}`,
        bio: d.description,
        location: d.location,
        website: d.website,
        email: d.email && !/noreply/.test(d.email) ? d.email : undefined,
        followers: d.followers_count,
        following: d.following_count,
        creation_date: iso(d.created),
        last_seen: iso(d.last_login),
        extra: { 'Starred repos': d.starred_repos_count, Pronouns: d.pronouns },
        raw: d,
      };
    },
  },
  {
    id: 'launchpad',
    name: 'Launchpad',
    category: 'Development',
    types: ['username'],
    test: { positive: 'sabdfl', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[a-z0-9][a-z0-9+.-]{1,40}$/.test(query)) return null;
      const d = await http.json(`https://api.launchpad.net/1.0/~${enc(query)}`, { needs: 'name', notFound: [404, 410] });
      if (!d || !d.name) return null;
      return {
        username: d.name,
        name: d.display_name,
        profile_url: d.web_link,
        creation_date: iso(d.date_created),
        extra: { Karma: d.karma, 'Time zone': d.time_zone, Team: d.is_team, 'Hide email': d.hide_email_addresses },
        tags: [d.is_team && 'Team'],
        raw: { name: d.name, display_name: d.display_name, karma: d.karma, time_zone: d.time_zone, date_created: d.date_created, is_team: d.is_team },
      };
    },
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    category: 'Development',
    types: ['username'],
    test: { positive: 'julien-c', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.-]{2,42}$/.test(query)) return null;
      let d = await http.json(`https://huggingface.co/api/users/${enc(query)}/overview`, { needs: 'user' });
      let org = false;
      if (!d) {
        d = await http.json(`https://huggingface.co/api/organizations/${enc(query)}/overview`, { needs: 'name' });
        org = Boolean(d);
      }
      if (!d) return null;
      const username = d.user || d.name || query;
      const avatar = d.avatarUrl && (d.avatarUrl.startsWith('http') ? d.avatarUrl : `https://huggingface.co${d.avatarUrl}`);
      return {
        id: d._id,
        username,
        name: d.fullname,
        picture_url: avatar,
        profile_url: `https://huggingface.co/${username}`,
        followers: d.numFollowers,
        following: d.numFollowing,
        creation_date: iso(d.createdAt),
        premium: d.isPro,
        extra: { Models: d.numModels, Datasets: d.numDatasets, Spaces: d.numSpaces, Likes: d.numLikes, Papers: d.numPapers, Organization: org || undefined },
        tags: [d.isPro && 'PRO', org && 'Organization'],
        raw: d,
      };
    },
  },
  {
    id: 'mixcloud',
    name: 'Mixcloud',
    category: 'Music',
    types: ['username'],
    test: { positive: 'mixcloud', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,40}$/.test(query)) return null;
      const d = await http.json(`https://api.mixcloud.com/${enc(query)}/`, { needs: 'username' });
      if (!d || !d.username) return null;
      return {
        username: d.username,
        name: d.name,
        bio: d.biog,
        location: [d.city, d.country].filter(Boolean).join(', ') || undefined,
        picture_url: d.pictures?.extra_large || d.pictures?.large,
        profile_url: d.url,
        followers: d.follower_count,
        following: d.following_count,
        creation_date: iso(d.created_time),
        last_seen: iso(d.updated_time),
        premium: d.is_premium,
        extra: { Uploads: d.cloudcast_count, Pro: d.is_pro },
        raw: d,
      };
    },
  },
  {
    id: 'wattpad',
    name: 'Wattpad',
    category: 'Blogging',
    types: ['username'],
    test: { positive: 'Wattpad', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w-]{2,20}$/.test(query)) return null;
      const d = await http.json(`https://www.wattpad.com/api/v3/users/${enc(query)}?fields=username,name,avatar,description,location,createDate,numFollowers,numFollowing,numStoriesPublished,verified,website,isPrivate`, { needs: 'username', notFound: [400, 404], says: /not ?found/i, browser: true });
      if (!d || !d.username) return null;
      return {
        username: d.username,
        name: d.name,
        bio: d.description,
        location: d.location,
        website: d.website,
        picture_url: d.avatar,
        profile_url: `https://www.wattpad.com/user/${d.username}`,
        followers: d.numFollowers,
        following: d.numFollowing,
        creation_date: iso(d.createDate),
        verified: d.verified,
        private: d.isPrivate,
        extra: { 'Published stories': d.numStoriesPublished },
        raw: d,
      };
    },
  },
  {
    id: 'twitch',
    name: 'Twitch',
    category: 'Video',
    types: ['username'],
    requires: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'],
    test: { positive: 'twitch', negative: NEG_USERNAME },
    async run({ query, http, env }) {
      if (!/^\w{3,25}$/.test(query)) return null;
      const token = await twitchToken(http, env);
      const r = await http.search(`https://api.twitch.tv/helix/users?login=${enc(query.toLowerCase())}`, { needs: 'data', headers: { 'client-id': env.TWITCH_CLIENT_ID, authorization: `Bearer ${token}` } });
      const d = r?.data?.[0];
      if (!d) return null;
      return {
        id: d.id,
        username: d.login,
        name: d.display_name,
        bio: d.description,
        picture_url: d.profile_image_url,
        banner_url: d.offline_image_url,
        profile_url: `https://www.twitch.tv/${d.login}`,
        creation_date: iso(d.created_at),
        extra: { 'Broadcaster type': d.broadcaster_type || undefined, Type: d.type || undefined },
        tags: [d.broadcaster_type],
        raw: d,
      };
    },
  },
  {
    id: 'lastfm',
    name: 'Last.fm',
    category: 'Music',
    types: ['username'],
    requires: ['LASTFM_API_KEY'],
    test: { positive: 'RJ', negative: NEG_USERNAME },
    async run({ query, http, env }) {
      if (!/^[\w-]{2,15}$/.test(query)) return null;
      const r = await http.raw(`https://ws.audioscrobbler.com/2.0/?method=user.getinfo&user=${enc(query)}&api_key=${enc(env.LASTFM_API_KEY)}&format=json`);
      const d = JSON.parse(/^\s*\{/.test(r.text) ? r.text : '{}');
      if (d.error === 6) return null; // "User not found"
      const u = d.user;
      if (!u) throw new HttpError(r.status, d.message ? `Last.fm: ${d.message}` : describeStatus(r));
      return {
        username: u.name,
        name: u.realname?.trim() || undefined,
        picture_url: u.image?.find((i) => i.size === 'extralarge')?.['#text'] || undefined,
        profile_url: u.url,
        location: u.country && u.country !== 'None' ? u.country : undefined,
        creation_date: iso(Number(u.registered?.unixtime)),
        premium: u.subscriber === '1',
        extra: { Scrobbles: Number(u.playcount), Artists: Number(u.artist_count), Tracks: Number(u.track_count) },
        raw: u,
      };
    },
  },

  // ---- profile-page checks (status code based)
  site({ id: 'dribbble', name: 'Dribbble', category: 'Design', url: 'https://dribbble.com/{u}', pattern: /^[\w-]{2,30}$/, about: /\| ([\s\S]+?) \| Connect with them on Dribbble/, test: { positive: 'dribbble' } }),
  site({ id: 'itchio', name: 'itch.io', category: 'Gaming', url: 'https://{u}.itch.io/', pattern: /^[a-z0-9][a-z0-9-]{1,30}$/i, test: { positive: 'leafo' }, lower: true }),
  site({ id: 'flickr', name: 'Flickr', category: 'Photography', url: 'https://www.flickr.com/people/{u}/', pattern: /^[\w@-]{2,40}$/, about: ALL_TEXT, test: { positive: 'flickr' } }),
  site({ id: 'aboutme', name: 'About.me', category: 'Identity', url: 'https://about.me/{u}', pattern: /^[\w-]{2,40}$/, nameFrom: /^(.*?) on about\.me/, about: ALL_TEXT, test: { positive: 'tonyconrad' } }),
  site({ id: 'sourcehut', name: 'Sourcehut', category: 'Development', url: 'https://git.sr.ht/~{u}/', pattern: /^[a-z_][a-z0-9_-]{1,30}$/, test: { positive: 'sircmpwn' }, lower: true }),
  site({ id: 'gumroad', name: 'Gumroad', category: 'Creators', url: 'https://{u}.gumroad.com/', pattern: /^[a-z0-9]{3,40}$/i, nameFrom: /^Subscribe to (.+)$/, test: { positive: 'sahil' }, lower: true }),
  {
    id: 'archiveorg',
    name: 'Internet Archive',
    category: 'Archives',
    types: ['username'],
    test: { positive: 'jason_scott', negative: NEG_USERNAME },
    async run({ query, http }) {
      if (!/^[\w.-]{2,60}$/.test(query)) return null;
      const d = await http.json(`https://archive.org/metadata/@${enc(query.toLowerCase())}`, { timeout: 18000 });
      if (!d || !Object.keys(d).length) return null; // an empty answer means that there is no such account
      const m = d.metadata;
      if (!m) throw unreadable();
      const first = (v) => (Array.isArray(v) ? v[0] : v);
      return {
        username: query.toLowerCase(),
        name: first(m.title),
        bio: stripHtml(first(m.description)),
        profile_url: `https://archive.org/details/@${enc(query.toLowerCase())}`,
        picture_url: `https://archive.org/services/img/@${enc(query.toLowerCase())}`,
        creation_date: iso(first(m.addeddate) && `${String(first(m.addeddate)).replace(' ', 'T')}Z`),
        raw: m,
      };
    },
  },

  // ---- sites that refuse automated checks: links to open by hand, with no claim either way
  {
    id: 'username-manual',
    name: 'Check by hand',
    category: 'Manual checks',
    kind: 'links',
    types: ['username'],
    async run({ query }) {
      const u = enc(query);
      const sites = [
        ['Instagram', `https://www.instagram.com/${u}/`],
        ['Facebook', `https://www.facebook.com/${u}`],
        ['Snapchat', `https://www.snapchat.com/add/${u}`],
        ['LinkedIn', `https://www.linkedin.com/in/${u}`],
        ['Reddit', `https://www.reddit.com/user/${u}`],
        ['Twitch', `https://www.twitch.tv/${u}`],
        ['Spotify', `https://open.spotify.com/user/${u}`],
        ['Letterboxd', `https://letterboxd.com/${u}/`],
        ['Ko-fi', `https://ko-fi.com/${u}`],
        ['Buy Me a Coffee', `https://buymeacoffee.com/${u}`],
        ['Behance', `https://www.behance.net/${u}`],
        ['DeviantArt', `https://www.deviantart.com/${u}`],
        ['ArtStation', `https://www.artstation.com/${u}`],
        ['Unsplash', `https://unsplash.com/@${u}`],
        ['Bandcamp', `https://bandcamp.com/${u}`],
        ['Last.fm', `https://www.last.fm/user/${u}`],
        ['Product Hunt', `https://www.producthunt.com/@${u}`],
        ['Quora', `https://www.quora.com/profile/${u}`],
        ['Trakt', `https://trakt.tv/users/${u}`],
        ['osu!', `https://osu.ppy.sh/users/${u}`],
        ['Etsy', `https://www.etsy.com/shop/${u}`],
        ['eBay', `https://www.ebay.com/usr/${u}`],
        ['Web search', `https://duckduckgo.com/?q=${enc(`"${query}"`)}`],
      ];
      return { title: 'Open these yourself', subtitle: 'These sites refuse automated checks, so Footprint cannot say whether the name exists there.', links: sites.map(([label, url]) => ({ label, url })) };
    },
  },
];

/** MyAnimeList's public profile page, used when the Jikan API is unreachable. */
async function malPage(name, http) {
  const r = await http.text(`https://myanimelist.net/profile/${enc(name)}`, { browser: true, timeout: 12000 });
  if (!r) return null;
  if (!/'s Profile/i.test(htmlTitle(r.text) || '')) throw new Error('Jikan did not answer, and MyAnimeList asked for a human check');
  const html = r.text;
  const field = (label) => stripHtml(html.match(new RegExp(`user-status-title[^>]*>${label}</span>\\s*<span[^>]*>([\\s\\S]*?)</span>`))?.[1]);
  return {
    username: name,
    picture_url: html.match(/<img[^>]+data-src="(https:\/\/cdn\.myanimelist\.net\/[^"]*userimages[^"]+)"/)?.[1],
    profile_url: `https://myanimelist.net/profile/${enc(name)}`,
    gender: field('Gender')?.toLowerCase(),
    location: field('Location'),
    creation_date: iso(field('Joined')),
    extra: { Birthday: field('Birthday'), 'Last online': field('Last Online') },
    raw: { source: 'profile page' },
  };
}

// Reddit app-only token (official OAuth), cached until shortly before expiry.
let redditCache = null;
async function redditToken(http, env) {
  if (redditCache && redditCache.expires > Date.now()) return redditCache.token;
  const auth = Buffer.from(`${env.REDDIT_CLIENT_ID}:${env.REDDIT_CLIENT_SECRET}`).toString('base64');
  const r = await http.json('https://www.reddit.com/api/v1/access_token', { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials' }), headers: { authorization: `Basic ${auth}` } });
  if (!r?.access_token) throw new HttpError(401, 'Reddit refused the key');
  redditCache = { token: r.access_token, expires: Date.now() + ((r.expires_in || 3600) - 300) * 1000 };
  return redditCache.token;
}

// Twitch app access token (client credentials), cached until shortly before expiry.
let twitchCache = null;
async function twitchToken(http, env) {
  if (twitchCache && twitchCache.expires > Date.now()) return twitchCache.token;
  const r = await http.json('https://id.twitch.tv/oauth2/token', { method: 'POST', body: new URLSearchParams({ client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET, grant_type: 'client_credentials' }), notFound: [400, 403] });
  if (!r?.access_token) throw new HttpError(401, 'Twitch refused the key');
  twitchCache = { token: r.access_token, expires: Date.now() + (r.expires_in - 300) * 1000 };
  return twitchCache.token;
}

/** The names of the packages a person looks after, from PyPI's official XML-RPC interface. */
async function pypiPackages(user, http) {
  const r = await http.text('https://pypi.org/pypi', {
    method: 'POST',
    headers: { 'content-type': 'text/xml' },
    body: `<?xml version="1.0"?><methodCall><methodName>user_packages</methodName><params><param><value><string>${user}</string></value></param></params></methodCall>`,
  });
  if (!/<methodResponse>/.test(r?.text || '') || /<fault>/.test(r.text)) throw new Error('PyPI did not answer');
  return unique([...r.text.matchAll(/<string>(?:Owner|Maintainer)<\/string><\/value>\s*<value><string>([^<]+)<\/string>/g)].map((m) => m[1]));
}
