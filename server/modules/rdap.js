// Registration data (RDAP): who holds a domain, or a range of IP addresses.
import { enc, keep } from './util.js';

const OPTIONS = { needs: 'objectClassName', notFound: [404, 400], headers: { accept: 'application/rdap+json, application/json' }, cacheTtl: 6 * 3600e3 };

/** Ending of a domain -> address of its registry, as listed by IANA. */
const registries = keep(24 * 3600e3, async (http) => {
  const d = await http.search('https://data.iana.org/rdap/dns.json', { needs: 'services', shared: true });
  return new Map(d.services.flatMap(([endings, addresses]) => endings.map((e) => [e, addresses.find((a) => a.startsWith('https:'))])));
});

/** What the registry says about a domain, or null when it is not registered. */
export async function domainRegistration(domain, http) {
  const ending = domain.split('.').pop();
  const own = await registries(http).then((all) => all.get(ending), () => null);
  if (own) return http.json(`${own}domain/${enc(domain)}`, OPTIONS);
  // rdap.org also knows some registries that IANA does not list. When it does not know one either, that says nothing about the domain.
  const r = await http.raw(`https://rdap.org/domain/${enc(domain)}`, OPTIONS);
  if (r.status === 404 && new URL(r.url).host === 'rdap.org') throw new Error(`No public registration data is known for domains that end in .${ending}`);
  return http.json(r.url, OPTIONS);
}

/** What the regional registry says about the range that an IP address belongs to. */
export const networkRegistration = (ip, http) => http.json(`https://rdap-bootstrap.arin.net/bootstrap/ip/${enc(ip)}`, OPTIONS);

/** One field of a contact card, such as "fn" (name), "org", "email" or "tel". */
export function cardField(entity, field) {
  const v = (entity?.vcardArray?.[1] || []).find((x) => x[0] === field)?.[3];
  return Array.isArray(v) ? v.filter(Boolean).join(', ') : v || undefined;
}

/** The first contact with this role, looking up to two levels deep. */
export function findEntity(entities, role, depth = 0) {
  for (const e of entities || []) {
    if ((e.roles || []).includes(role)) return e;
    const nested = depth < 2 && findEntity(e.entities, role, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}
