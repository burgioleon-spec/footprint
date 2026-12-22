// Footprint web server.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import express from 'express';
import { fileURLToPath } from 'node:url';

// Load .env before anything reads process.env.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { ANSWERS, about, createSearch, pictureOf, running } = await import('./service.js');
const { sanitizeOptions } = await import('./engine.js');
const { MODULES } = await import('./modules/index.js');
const { TYPES } = await import('./detect.js');
const { resolverInfo } = await import('./dns.js');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3000;
const ACCESS_KEY = process.env.ACCESS_KEY || '';
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

if (!['127.0.0.1', 'localhost', '::1'].includes(HOST) && !ACCESS_KEY) {
  console.warn('\n  WARNING: Footprint is listening on a network address without ACCESS_KEY set.');
  console.warn('  Anyone who can reach this machine could run searches through it. Set ACCESS_KEY in .env.\n');
}

const app = express();
app.disable('x-powered-by');
// Set TRUST_PROXY=1 when a hosting service or reverse proxy passes requests on to Footprint.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || false);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  next();
});

// ---- keep other websites out
// Saved searches are private, and any page open in the browser can send requests to localhost.
// Refuse requests that arrive under an unexpected host name (DNS rebinding) or from another site.
const codespace = process.env.CODESPACE_NAME && `${process.env.CODESPACE_NAME}-${PORT}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || 'app.github.dev'}`;
const hostNames = new Set(['localhost', HOST, codespace, ...(process.env.ALLOWED_HOSTS || '').split(/[,\s]+/)].filter(Boolean).map((n) => n.toLowerCase()));
app.use((req, res, next) => {
  const name = (req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!ACCESS_KEY && !net.isIP(name) && !hostNames.has(name)) {
    return res.status(421).json({ error: `Footprint does not answer to "${name}". Add it to ALLOWED_HOSTS in .env if this is your own address.` });
  }
  const site = req.get('sec-fetch-site');
  if (req.path.startsWith('/api') && (site === 'cross-site' || site === 'same-site')) return res.status(403).json({ error: 'Requests from other websites are not allowed.' });
  next();
});

// ---- sign-in, switched on by setting ACCESS_KEY
// The page signs in once and gets a cookie. Programs can send the key itself in an "api-key" header.
const SESSION_MS = 30 * 864e5;
const COOKIE = { httpOnly: true, sameSite: 'strict', path: '/' };
const sessionSecret = ACCESS_KEY && crypto.scryptSync(ACCESS_KEY, 'footprint session', 32);
const sign = (expires) => crypto.createHmac('sha256', sessionSecret).update(String(expires)).digest('base64url');

function safeEqual(a, b) {
  const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

function hasSession(req) {
  const m = /(?:^|;\s*)footprint=(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
  return Boolean(m && Number(m[1]) > Date.now() && safeEqual(m[2], sign(m[1])));
}

// After 8 wrong keys an address has to wait, so the key cannot be guessed by trying many.
const wrongKeys = new Map(); // address -> { n, until }
function checkKey(req, key) {
  const w = wrongKeys.get(req.ip);
  if (w && w.until < Date.now()) wrongKeys.delete(req.ip);
  else if (w?.n >= 8) return { status: 429, error: 'Too many wrong keys. Wait 15 minutes, then try again.' };
  if (safeEqual(key || '', ACCESS_KEY)) {
    wrongKeys.delete(req.ip);
    return null;
  }
  if (wrongKeys.size > 10_000) wrongKeys.clear();
  wrongKeys.set(req.ip, { n: (wrongKeys.get(req.ip)?.n || 0) + 1, until: Date.now() + 15 * 60e3 });
  return { status: 401, error: 'That is not the right access key.' };
}

app.post('/api/session', express.json({ limit: '4kb' }), (req, res) => {
  if (!ACCESS_KEY) return res.json({ signed_in: true });
  const problem = checkKey(req, req.body?.key);
  if (problem) return res.status(problem.status).json({ error: problem.error });
  const expires = Date.now() + SESSION_MS;
  res.cookie('footprint', `${expires}.${sign(expires)}`, { ...COOKIE, secure: req.secure, maxAge: SESSION_MS });
  res.json({ signed_in: true });
});
app.delete('/api/session', (req, res) => res.clearCookie('footprint', COOKIE).json({ signed_in: false }));

app.use('/api', (req, res, next) => {
  if (!ACCESS_KEY || hasSession(req)) return next();
  const key = req.get('api-key');
  const problem = key ? checkKey(req, key) : { status: 401, error: 'Sign in first. Programs can send the access key in an "api-key" header.' };
  if (!problem) return next();
  if (req.path === '/meta') return res.json({ name: 'Footprint', access_key_required: true, signed_in: false });
  res.status(problem.status).json({ error: problem.error });
});

app.use(express.json({ limit: '36mb' })); // a 25 MB image is about 34 MB as base64

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---- what the pages ask for
app.get('/api/meta', wrap(async (req, res) => res.json({ ...(await about()), version: VERSION, access_key_required: Boolean(ACCESS_KEY), signed_in: true })));

app.get('/api/health', wrap(async (req, res) => {
  const dns = await resolverInfo().catch(() => null);
  res.json({ ok: true, version: VERSION, node: process.version, uptime_s: Math.round(process.uptime()), dns: dns ? { source: dns.source, servers: dns.servers } : null, running: running().length });
}));

app.get('/api/searches/:id/image', wrap(async (req, res) => {
  const picture = await pictureOf(req.params.id);
  if (!picture) return res.status(404).end();
  res.set({ 'Content-Type': picture.type, 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=3600' });
  res.send(picture.buffer);
}));

for (const [request, answer] of Object.entries(ANSWERS)) {
  const [method, address] = request.split(' ');
  app[method.toLowerCase()](`/api${address}`, wrap(async (req, res) => res.json(await answer(req.params, req.body, req.query))));
}

// ---- API compatible with the documented commercial "v2" layout
// POST/GET /api/v2/request         -> JSON array of results once every module has finished
// POST/GET /api/v2/request/stream  -> newline-delimited JSON, one result per line as modules finish
function v2Params(req) {
  const p = { ...req.query, ...(req.body || {}) };
  return {
    type: p.type,
    query: p.query,
    includeAll: p.include_all === true || p.include_all === 'true',
    options: sanitizeOptions({ timeout: p.timeout, exactName: p.exact_match === undefined ? true : p.exact_match === true || p.exact_match === 'true', save: p.save === true || p.save === 'true' }),
  };
}
const v2Filter = (includeAll) => (r) => includeAll || r.status === 'found';

async function v2(req, res) {
  const p = v2Params(req);
  if (!p.type || !TYPES.includes(p.type) || p.type === 'image') return res.status(400).json({ error: `type must be one of ${TYPES.filter((t) => t !== 'image').join(', ')}` });
  const s = await createSearch({ type: p.type, query: p.query, options: p.options });
  s.once('done', (rec) => res.json(rec.results.filter(v2Filter(p.includeAll))));
  res.on('close', () => !res.writableEnded && s.cancel());
}

async function v2Stream(req, res) {
  const p = v2Params(req);
  if (!p.type || !TYPES.includes(p.type) || p.type === 'image') return res.status(400).json({ error: `type must be one of ${TYPES.filter((t) => t !== 'image').join(', ')}` });
  const s = await createSearch({ type: p.type, query: p.query, options: p.options });
  res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const keep = v2Filter(p.includeAll);
  const onResult = (r) => keep(r) && res.write(`${JSON.stringify(r)}\n`);
  s.on('result', onResult);
  s.once('done', () => {
    s.off('result', onResult);
    res.end();
  });
  res.on('close', () => {
    s.off('result', onResult);
    if (s.status === 'running') s.cancel();
  });
}

app.post('/api/v2/request', wrap(v2));
app.get('/api/v2/request', wrap(v2));
app.post('/api/v2/request/stream', wrap(v2Stream));
app.get('/api/v2/request/stream', wrap(v2Stream));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---- static UI
app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /\n'));
const vendor = (...p) => express.static(path.join(ROOT, 'node_modules', ...p), { maxAge: '7d' });
app.use('/vendor/leaflet', vendor('leaflet', 'dist'));
app.use('/vendor/fonts/bricolage', vendor('@fontsource-variable', 'bricolage-grotesque', 'files'));
app.use('/vendor/fonts/plex-sans', vendor('@fontsource', 'ibm-plex-sans', 'files'));
app.use('/vendor/fonts/plex-mono', vendor('@fontsource', 'ibm-plex-mono', 'files'));
app.use(express.static(path.join(ROOT, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.get(/^\/[^.]*$/, (req, res) => res.redirect('/')); // every page of Footprint is at "/", with its name after a "#"
app.use((req, res) => res.status(404).type('text').send('Not found'));

// ---- errors
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 413 ? 'That upload is too large (25 MB limit)' : err.message || 'Something went wrong' });
});

const shown = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : net.isIPv6(HOST) ? `[${HOST}]` : HOST;
const address = `http://${shown}:${PORT}`;

/** With "--open", shows the page in the browser. Footprint.cmd uses it. */
const wantsBrowser = process.argv.includes('--open');
function openBrowser() {
  const [command, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '', address] : [process.platform === 'darwin' ? 'open' : 'xdg-open', address];
  spawn(command, args, { stdio: 'ignore' }).on('error', () => console.log(`  Open ${address} in your browser.\n`));
}

const server = app.listen(PORT, HOST);
server.on('listening', () => {
  console.log(`\n  Footprint ${VERSION} is running at ${address}`);
  console.log(`  ${MODULES.length} modules loaded. Press Ctrl+C to stop.\n`);
  if (wantsBrowser) openBrowser();
});
server.on('error', async (err) => {
  process.exitCode = 1;
  if (err.code !== 'EADDRINUSE') return console.error(err);
  const other = await fetch(`${address}/api/meta`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
  if (other?.name !== 'Footprint') return console.error(`\n  Port ${PORT} is already in use by another program. Set PORT in .env to use another port.\n`);
  console.log(`\n  Footprint is already running at ${address}\n`);
  process.exitCode = 0;
  if (wantsBrowser) openBrowser();
});
