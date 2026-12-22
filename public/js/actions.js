// What can be done with a value wherever it is shown: search it, copy it, put it on the board.
import { count, copy, dialog, h, menu, plural, toast } from './dom.js';
import { SignedOut, TYPE_ICON, api, changeSettings, inPage, meta, settings, startSearch } from './store.js';

/** How each kind of value is named in a sentence. */
const WORD = { email: 'email', phone: 'phone number', username: 'username', name: 'name', image: 'picture', domain: 'domain', ip: 'IP address', wallet: 'wallet', darkweb: 'keyword', place: 'place', company: 'company', account: 'account', hint: 'hint', note: 'note' };
export const word = (type) => WORD[type] || type;
export const itemIcon = (type) => TYPE_ICON[type] || { place: 'pin', company: 'users', account: 'id', hint: 'eyeoff', note: 'note' }[type] || 'info';

export const LAWFUL = 'I have a lawful reason to search for this and will not use it to stalk, harass or discriminate against anyone.';
/** Searching needs a lawful reason. The answer is remembered in this browser. */
async function agreed() {
  if (settings.lawful) return true;
  const yes = await dialog({ title: 'Before you search', body: h('p', {}, LAWFUL), actions: [{ label: 'Cancel', value: '' }, { label: 'I confirm', value: 'yes', kind: 'main' }] });
  if (yes) changeSettings({ lawful: true });
  return Boolean(yes);
}

/** Show an error, unless it only means that the sign-in page is about to appear. */
export const problem = (err) => err instanceof SignedOut || toast(err.message);

/** Start one or more searches and open the first. Returns the ones that could not start. */
export async function go(jobs) {
  // A new browser tab has to be opened during the click itself, or the browser blocks it.
  const tab = settings.newTab && settings.lawful && !inPage ? open('about:blank', '_blank') : null;
  if (!(await agreed())) return [];
  const made = [];
  const failed = [];
  for (const job of [jobs].flat()) {
    try {
      made.push(await startSearch(job));
    } catch (err) {
      failed.push({ job, message: err.message, signedOut: err instanceof SignedOut });
    }
  }
  if (!made.length) tab?.close();
  else if (tab) tab.location.replace(new URL(`#/s/${made[0].id}`, location.href.split('#')[0]));
  else location.hash = `#/s/${made[0].id}`;
  if (made.length > 1) toast(`${count(made.length)} searches started. Switch between them at the top of the page.`);
  return failed;
}

/** Search one value; problems are shown as a message. */
export async function searchFor(type, query) {
  for (const f of await go({ type, query })) if (!f.signedOut) toast(f.message);
}

// ---------------------------------------------------------------- board
const pair = (e) => [e.from, e.to].sort().join('|');

/** Give new items a free place in rings around the item they are linked to. */
function place(nodes, fresh, edges) {
  const at = new Map(nodes.map((n) => [n.id, n]));
  const taken = nodes.filter((n) => !fresh.has(n.id));
  const free = (x, y) => !taken.some((n) => Math.abs(n.x - x) < 210 && Math.abs(n.y - y) < 66);
  for (const n of nodes.filter((x) => fresh.has(x.id))) {
    const link = edges.find((e) => (e.to === n.id && !fresh.has(e.from)) || (e.from === n.id && !fresh.has(e.to)));
    const hub = link && at.get(link.to === n.id ? link.from : link.to);
    const right = Math.max(0, ...taken.map((t) => t.x + 420));
    const [cx, cy] = hub ? [hub.x, hub.y] : taken.length ? [right, 0] : [0, 0];
    let spot = [cx, cy];
    for (let ring = 0; !free(...spot); ring++) {
      const slots = Math.max(6, ring * 7);
      for (let s = 0; s < slots; s++) {
        const a = (s / slots) * 2 * Math.PI + ring * 0.4;
        spot = [cx + Math.cos(a) * (ring + 1) * 235, cy + Math.sin(a) * (ring + 1) * 130];
        if (free(...spot)) break;
      }
    }
    [n.x, n.y] = spot.map(Math.round);
    taken.push(n);
    fresh.delete(n.id);
  }
}

/** Merge items into a board. Items that are already there are kept as they are. Returns how many were new. */
export function mergeBoard(board, { nodes, edges }) {
  const have = new Map(board.nodes.map((n) => [n.id, n]));
  const links = new Set(board.edges.map(pair));
  const fresh = new Set();
  for (const n of nodes) {
    if (have.has(n.id)) continue;
    const copyOf = { ...n };
    have.set(n.id, copyOf);
    board.nodes.push(copyOf);
    fresh.add(n.id);
  }
  for (const e of edges) {
    if (e.from === e.to || links.has(pair(e)) || !have.has(e.from) || !have.has(e.to)) continue;
    links.add(pair(e));
    board.edges.push({ from: e.from, to: e.to, label: e.label || '' });
  }
  const added = fresh.size;
  place(board.nodes, fresh, board.edges);
  return added;
}

export async function addToBoard(graph) {
  try {
    const board = await api('/board');
    const added = mergeBoard(board, graph);
    await api('/board', 'PUT', board);
    toast(added ? `Added ${plural(added, 'item')} to the board` : 'Already on the board', { label: 'Open board', run: () => (location.hash = '#/board') });
  } catch (err) {
    problem(err);
  }
}

// ---------------------------------------------------------------- menu for one value
/** v: { type, value, sources?: [{ name, url }], graph? } */
export function valueMenu(anchor, v) {
  const canSearch = meta.types.includes(v.type);
  const links = (v.sources || []).filter((s) => s.url);
  menu(anchor, [
    canSearch && { label: `Search this ${word(v.type)}`, icon: 'search', run: () => searchFor(v.type, v.value) },
    ['name', 'username', 'company', 'domain'].includes(v.type) && { label: 'Search it as a dark web keyword', icon: 'mask', run: () => searchFor('darkweb', v.value) },
    v.type === 'company' && { label: 'Search it as a name', icon: 'user', run: () => searchFor('name', v.value) },
    { label: `Copy ${word(v.type)}`, icon: 'copy', run: () => copy(v.value) },
    v.type === 'domain' && { label: 'Open the website', href: `https://${v.value}` },
    v.type === 'place' && { label: 'Find on OpenStreetMap', icon: 'pin', href: `https://www.openstreetmap.org/search?query=${encodeURIComponent(v.value)}` },
    v.graph && { label: 'Add to board', icon: 'board', run: () => addToBoard(v.graph) },
    links.length > 0 && { heading: 'Given by' },
    ...links.slice(0, 12).map((s) => ({ label: s.name, href: s.url })),
  ]);
}
