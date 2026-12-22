// Profile checks for sites without a public API: load the public profile page once and see
// whether the site says it exists. Less certain than an API answer, so these modules are
// marked reliable: false and the UI labels them "page check".
import { HttpError, describeStatus } from '../http.js';
import { enc, metaContent, htmlTitle, NEG_USERNAME } from './util.js';

export const ALL_TEXT = /^([\s\S]+)$/; // for "about", where the whole description is the person's

// Pages that ask the visitor to prove they are human. Footprint does not try to get past them.
const CHALLENGE = /just a moment\.\.\.|client challenge|making sure you(?:&#39;|')re not a bot|attention required! \| cloudflare|verify you are (?:a )?human/i;

/**
 * nameFrom: finds the person's name in the page title.
 * about: finds the person's own words in the page description. Leave it out where a site puts its slogan there.
 * face: false where the preview picture is the site's logo.
 */
export function site({ id, name, category, url, pattern, notFoundText, nameFrom, about, face = true, test, lower = false }) {
  return {
    id,
    name,
    category,
    types: ['username'],
    reliable: false,
    test: { negative: NEG_USERNAME, ...test },
    async run({ query, http }) {
      const u = lower ? query.toLowerCase() : query;
      if (pattern && !pattern.test(u)) return null;
      const target = url.replace('{u}', enc(u));
      let r = await http.raw(target, { browser: true, redirect: 'manual', timeout: 14000 });
      if (r.status >= 300 && r.status < 400) {
        // A redirect that keeps the name is a spelling fix; any other redirect means "no such page".
        const loc = r.headers.get('location') || '';
        if (!loc.toLowerCase().includes(u.toLowerCase())) return null;
        r = await http.raw(new URL(loc, target).toString(), { browser: true, redirect: 'manual', timeout: 14000 });
        if (r.status >= 300 && r.status < 400) return null;
      }
      if (r.status === 404 || r.status === 410) return null;
      if (r.status !== 200) throw new HttpError(r.status, describeStatus(r.status));
      const html = r.text;
      const heading = metaContent(html, 'og:title') || htmlTitle(html) || '';
      if (CHALLENGE.test(htmlTitle(html) || '')) throw new Error('The site asked for a human check, so the profile could not be verified');
      if (notFoundText && notFoundText.test(html)) return null;
      const found = nameFrom ? heading.match(nameFrom)?.[1]?.trim() : undefined;
      const text = metaContent(html, 'og:description') || metaContent(html, 'description') || '';
      return {
        username: u,
        name: found && found.toLowerCase() !== u.toLowerCase() ? found : undefined,
        bio: about ? text.match(about)?.[1]?.trim() : undefined,
        picture_url: face ? metaContent(html, 'og:image') : undefined,
        profile_url: r.url && /^https?:/.test(r.url) ? r.url : target,
        raw: { title: heading, checked: target },
      };
    },
  };
}
