// Module registry. Add a module by exporting it from one of these files.
//
// A module looks like:
// {
//   id: 'github',              unique id
//   name: 'GitHub',            display name
//   category: 'Development',   grouping in the UI
//   types: ['username'],       query types it accepts
//   kind: 'account',           'account' (default) = finds a profile; 'analysis' = facts about the query; 'links' = manual checks
//   requires: ['ENV_KEY'],     optional API keys (module is skipped until they are set in .env)
//   reliable: true,            false for status-code checks that can give false positives
//   timeout: 20000,            optional per-module timeout (ms)
//   test: { positive, negative, type },  sample queries for `npm run selftest` (type only when ambiguous)
//   async run(ctx) { ... }     return null when nothing is found, an object or an array of objects otherwise
// }
// ctx = { query, type, meta, options, env, http, image }
import username from './username.js';
import usernameMore from './username-more.js';
import email from './email.js';
import phone from './phone.js';
import name from './name.js';
import domain from './domain.js';
import ip from './ip.js';
import wallet from './wallet.js';
import image from './image.js';
import darkweb from './darkweb.js';
import more from './more.js';
import { adapt } from '../platform.js';

export const MODULES = [...username, ...usernameMore, ...email, ...phone, ...name, ...domain, ...ip, ...wallet, ...image, ...darkweb, ...more].map((m) => adapt({ kind: 'account', reliable: true, requires: [], ...m })).filter(Boolean);

const ids = new Set();
for (const m of MODULES) {
  if (ids.has(m.id)) throw new Error(`Duplicate module id: ${m.id}`);
  ids.add(m.id);
}

export function getModule(id) {
  return MODULES.find((m) => m.id === id);
}
