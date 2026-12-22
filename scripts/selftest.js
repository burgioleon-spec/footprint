// Checks lookup modules against their live sources.
//   npm run selftest                 every module that has a sample query
//   npm run selftest -- github steam only the named modules
//   npm run selftest -- --part=1/3   one third of them, to run several parts side by side
// "positive" samples must be found; "negative" samples must not be (catches false positives).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/store.js';

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { MODULES } = await import('../server/modules/index.js');
const { createHttp } = await import('../server/http.js');
const { detectType, normalizeQuery } = await import('../server/detect.js');
const { buildResult } = await import('../server/spec.js');
const { sanitizeOptions } = await import('../server/engine.js');

const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [part, parts] = (process.argv.find((a) => a.startsWith('--part='))?.slice(7) || '1/1').split('/').map(Number);
const PARALLEL = 12;
const verbose = process.argv.includes('--verbose');
const list = MODULES.filter((m) => m.test && (!only.length || only.includes(m.id))).filter((_, n) => n % parts === part - 1);

async function check(mod, sample) {
  const detected = detectType(sample);
  const type = mod.test.type || (mod.types.includes(detected) ? detected : mod.types[0]);
  const options = sanitizeOptions({});
  const norm = normalizeQuery(type, sample, options);
  const limit = mod.timeout || 20000;
  const started = Date.now();
  const http = createHttp(AbortSignal.timeout(limit));
  try {
    const out = await Promise.race([
      mod.run({ query: norm.query, type, meta: norm.meta, options, env: process.env, http, image: null }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), limit + 500).unref()),
    ]);
    const found = Boolean(out && (!Array.isArray(out) || out.length));
    const rec = buildResult(mod, { query: norm.query, type }, found ? 'found' : 'not_found', out);
    return { state: found ? 'found' : 'none', ms: Date.now() - started, rec };
  } catch (err) {
    return { state: 'error', ms: Date.now() - started, error: err.message };
  }
}

const rows = [];
let i = 0;
async function worker() {
  while (i < list.length) {
    const mod = list[i++];
    const missing = (mod.requires || []).filter((k) => !process.env[k]);
    if (missing.length) {
      rows.push({ id: mod.id, verdict: 'SKIP', note: `needs ${missing.join(', ')}` });
      continue;
    }
    const pos = mod.test.positive ? await check(mod, mod.test.positive) : null;
    const neg = mod.test.negative ? await check(mod, mod.test.negative) : null;
    const posOk = !pos || pos.state === 'found';
    const negOk = !neg || neg.state === 'none';
    const fields = pos?.rec?.spec_format?.[0] ? Object.keys(pos.rec.spec_format[0]).filter((k) => k !== 'registered' && k !== 'platform_variables').length + pos.rec.spec_format[0].platform_variables.length : 0;
    rows.push({
      id: mod.id,
      verdict: posOk && negOk ? 'PASS' : 'FAIL',
      note: [pos && `exists: ${pos.state}${pos.error ? ` (${pos.error})` : ''} ${pos.ms}ms, ${fields} fields`, neg && `missing: ${neg.state}${neg.error ? ` (${neg.error})` : ''}`].filter(Boolean).join(' | '),
    });
    if (verbose && pos?.rec) console.log(mod.id, JSON.stringify(pos.rec.front_schemas[0]?.body, null, 1));
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));

rows.sort((a, b) => a.verdict.localeCompare(b.verdict) || a.id.localeCompare(b.id));
for (const r of rows) console.log(`${r.verdict}  ${r.id.padEnd(20)} ${r.note}`);
const failed = rows.filter((r) => r.verdict === 'FAIL').length;
console.log(`\n${rows.filter((r) => r.verdict === 'PASS').length} passed, ${failed} failed, ${rows.filter((r) => r.verdict === 'SKIP').length} skipped`);
process.exitCode = failed ? 1 : 0;
setTimeout(() => process.exit(), 300).unref(); // lookups that still hang; leaving at once can crash Node on Windows
