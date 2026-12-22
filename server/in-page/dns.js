// DNS lookups for a web page, which cannot ask DNS servers directly. Two public DNS services
// also answer over HTTPS. Same functions as ../dns.js, with the same rule: an empty list means
// "no such record", and a lookup that failed is an error.
const SERVICES = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'];
const NUMBER = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, CAA: 257 };

export const resolverInfo = async () => ({ source: 'public', servers: SERVICES });

async function ask(name, type) {
  let problem;
  for (const service of SERVICES) {
    try {
      const r = await fetch(`${service}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
      const d = r.ok ? await r.json() : { Status: `HTTP ${r.status}` };
      // 0 is an answer, 3 means that the name does not exist.
      if (d.Status === 0 || d.Status === 3) return (d.Answer || []).filter((a) => a.type === NUMBER[type]).map((a) => a.data);
      problem = d.Status;
    } catch (err) {
      problem = err.name === 'TimeoutError' ? 'no answer in time' : 'no answer';
    }
  }
  throw new Error(`DNS lookup failed (${problem})`);
}

const host = (s) => s.replace(/\.$/, '').toLowerCase();

export const resolve4 = (n) => ask(n, 'A');
export const resolve6 = (n) => ask(n, 'AAAA');
export const resolveNs = async (n) => (await ask(n, 'NS')).map(host);
export const resolveCname = async (n) => (await ask(n, 'CNAME')).map(host);
export const resolveMx = async (n) => (await ask(n, 'MX')).map((s) => s.split(/\s+/)).map(([priority, exchange]) => ({ priority: Number(priority), exchange: host(exchange) }));

/** A text record is one or more quoted pieces: "v=spf1 …" "…". */
export const resolveTxt = async (n) => (await ask(n, 'TXT')).map((s) => (s.startsWith('"') ? [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(\d{3})/g, (_, d) => String.fromCharCode(Number(d))).replace(/\\(.)/g, '$1')) : [s]));

export async function resolveSoa(n) {
  const [first] = await ask(n, 'SOA');
  if (!first) return null;
  const [nsname, hostmaster, ...numbers] = first.split(/\s+/);
  const [serial, refresh, retry, expire, minttl] = numbers.map(Number);
  return { nsname: host(nsname), hostmaster: host(hostmaster), serial, refresh, retry, expire, minttl };
}

/** Written as 0 issue "ca.example", or as bytes: \# 19 00 05 69 73 73 75 65 … */
export async function resolveCaa(n) {
  return (await ask(n, 'CAA')).flatMap((s) => {
    let [, flags, tag, value] = s.match(/^(\d+)\s+(\w+)\s+"?(.*?)"?$/) || [];
    if (s.startsWith('\\#')) {
      const bytes = s.split(/\s+/).slice(2).join('').match(/../g).map((b) => parseInt(b, 16));
      const text = String.fromCharCode(...bytes.slice(2));
      [flags, tag, value] = [bytes[0], text.slice(0, bytes[1]), text.slice(bytes[1])];
    }
    return tag ? [{ critical: Number(flags), [tag]: value }] : [];
  });
}

/** 1.2.3.4 -> 4.3.2.1.in-addr.arpa, 2001:db8::1 -> 1.0.0.0…ip6.arpa */
function backwards(ip) {
  if (!ip.includes(':')) return `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
  const [head, tail] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split('::').map((p) => (p ? p.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return `${[...groups.map((g) => g.padStart(4, '0')).join('')].reverse().join('.')}.ip6.arpa`;
}
export const reverse = async (ip) => (await ask(backwards(ip), 'PTR')).map(host);

export async function lookup(name) {
  const [four, six] = await Promise.allSettled([resolve4(name), resolve6(name)]);
  const [v4, v6] = [four.value || [], six.value || []];
  if (!v4.length && !v6.length && (four.reason || six.reason)) throw four.reason || six.reason;
  return [...v4.map((address) => ({ address, family: 4 })), ...v6.map((address) => ({ address, family: 6 }))];
}
