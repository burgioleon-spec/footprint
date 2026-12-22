// DNS lookups that keep working when Node cannot see the system's DNS servers.
//
// Node's resolver reads the server list from the OS. Behind some VPNs, ad blockers and
// virtual adapters it only finds 127.0.0.1, where nothing answers, and every query fails.
// So: use the system servers when they respond, otherwise fall back to DNS_SERVERS from
// .env, or to public resolvers.
//
// "No such record" and "the lookup failed" are different answers. The helpers here return an
// empty list only for the first, and throw for the second, so a network problem is never
// reported as "nothing found".
import dns from 'node:dns';

const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND', 'ENONAME']);
const PUBLIC = ['1.1.1.1', '8.8.8.8'];

let choice = null;

function makeResolver(servers) {
  const r = new dns.promises.Resolver({ timeout: 4000, tries: 2 });
  if (servers) r.setServers(servers);
  return r;
}

async function answers(resolver) {
  try {
    await resolver.resolve4('example.com');
    return true;
  } catch (err) {
    return NO_RECORD.has(err.code);
  }
}

async function pick() {
  const configured = (process.env.DNS_SERVERS || '').split(/[,\s]+/).filter(Boolean);
  if (configured.length) return { resolver: makeResolver(configured), source: 'configured', servers: configured };
  const quick = new dns.promises.Resolver({ timeout: 1500, tries: 1 });
  if (await answers(quick)) return { resolver: makeResolver(), source: 'system', servers: dns.getServers() };
  return { resolver: makeResolver(PUBLIC), source: 'public', servers: PUBLIC };
}

/** The resolver in use, chosen once per run. */
export function resolverInfo() {
  choice ??= pick().catch((err) => {
    choice = null;
    throw err;
  });
  return choice;
}

async function query(method, ...args) {
  const { resolver } = await resolverInfo();
  try {
    return await resolver[method](...args);
  } catch (err) {
    if (NO_RECORD.has(err.code)) return method === 'resolveSoa' ? null : [];
    throw new Error(`DNS lookup failed (${err.code || err.message})`);
  }
}

export const resolve4 = (n) => query('resolve4', n);
export const resolve6 = (n) => query('resolve6', n);
export const resolveMx = (n) => query('resolveMx', n);
export const resolveNs = (n) => query('resolveNs', n);
export const resolveTxt = (n) => query('resolveTxt', n);
export const resolveCname = (n) => query('resolveCname', n);
export const resolveCaa = (n) => query('resolveCaa', n);
export const resolveSoa = (n) => query('resolveSoa', n);
export const reverse = (ip) => query('reverse', ip);

/** Every address that this computer would connect to for a host name. */
export const lookup = (host) => dns.promises.lookup(host, { all: true });
