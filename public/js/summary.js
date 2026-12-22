// The summary of a search: everything found, merged and grouped.
import { day, h, icon, menu, out, picture, plural, sections } from './dom.js';
import { chip, hoursChart, manualLinks, table } from './cards.js';
import { searchFor } from './actions.js';
import { nodeId, rootOf } from './digest.js';
import { meta, showPictures } from './store.js';

const GROUPS = [
  ['name', 'Names'],
  ['username', 'Usernames'],
  ['email', 'Emails'],
  ['phone', 'Phone numbers'],
  ['hint', 'Partly hidden contact details'],
  ['place', 'Places'],
  ['company', 'Work and organisations'],
  ['domain', 'Websites and domains'],
  ['ip', 'IP addresses'],
  ['wallet', 'Wallets'],
];

const row = (title, ...body) => h('section', { class: 'fact' }, h('h2', {}, title), h('div', { class: 'fact-body' }, body));

/** The first items of a long list, with a button for the rest. */
function few(kind, list, first, make) {
  const box = h('div', { class: kind }, list.slice(0, first).map(make));
  if (list.length > first) {
    const more = h('button', { type: 'button', class: 'textlink', onclick: () => more.replaceWith(...list.slice(first).map(make)) }, `Show ${list.length - first} more`);
    box.append(more);
  }
  return box;
}

function chips(rec, list) {
  const root = rootOf(rec);
  const make = (v) => chip({ ...v, graph: { nodes: [root, { id: nodeId(v.type, v.value), type: v.type, value: v.value, label: v.value }], edges: [{ from: root.id, to: nodeId(v.type, v.value), label: '' }] } }, { icon: false });
  return few('chips', list, 14, make);
}

function photo(rec, p) {
  const b = h('button', { type: 'button', class: 'photo', 'data-photo': true, 'aria-haspopup': 'menu', 'aria-label': `Picture from ${p.source}`, onclick: () => menu(b, [
    { label: 'Examine this picture', icon: 'image', run: () => searchFor('image', p.image) },
    p.url && { label: `Open on ${p.source}`, href: p.url },
    { label: 'Open the picture', icon: 'external', href: p.image },
  ]) }, picture(p.image, { 'data-frame': '.photo' }), h('span', {}, p.source));
  return b;
}

function accounts(list) {
  const byCategory = Map.groupBy ? Map.groupBy(list, (a) => a.category) : list.reduce((m, a) => m.set(a.category, [...(m.get(a.category) || []), a]), new Map());
  return h('div', { class: 'accounts' }, [...byCategory].map(([category, rows]) => h('div', {}, h('h3', {}, category), h('ul', {}, rows.map((a) => h('li', {}, a.url ? out(a.url, a.name) : a.name, h('span', { class: 'muted' }, [a.title && a.title !== a.name && a.title, a.weak && 'page only'].filter(Boolean).join(', '))))))));
}

const nothing = (rec) => h('div', { class: 'empty' },
  h('h2', {}, 'Nothing found'),
  h('p', {}, rec.summary.errors ? `No source found anything, but ${plural(rec.summary.errors, 'source')} did not answer. Search again in a few minutes, or check the spelling.` : 'No source found anything public for this. Check the spelling, or try another kind of clue.'));

/** Draw, or update, the summary of a search. */
export function drawSummary(root, rec, d) {
  const list = [];
  const put = (name, data, build) => (Array.isArray(data) ? data.length : data) && list.push([name, data, build]);
  const people = ['username', 'name'].includes(rec.type) && d.accounts.length > 1;
  const running = rec.status === 'running';

  put('people', people && rec.type, () => h('p', { class: 'flag wide' }, icon('users', 18), h('span', {}, rec.type === 'name' ? 'These are different people who may share a name. Compare pictures, places and dates before linking them.' : 'The same username can belong to different people. Compare pictures, places and dates before linking accounts.')));
  put('facts', d.facts, (facts) => h('dl', { class: 'facts' }, facts.map((f) => h('div', { class: f.state }, h('dt', {}, f.label), h('dd', {}, f.text), h('dd', { class: 'src' }, f.source)))));
  put('photos', showPictures() && d.photos, (p) => row('Pictures', few('photos', p, 18, (x) => photo(rec, x))));
  for (const [type, title] of GROUPS) put(type, d.values[type], (v) => row(title, chips(rec, v)));
  put('bios', d.bios, (bios) => row('In their own words', few('quotes', bios, 8, (b) => h('blockquote', {}, h('p', {}, b.text.length > 420 ? `${b.text.slice(0, 420)}…` : b.text), h('footer', {}, b.url ? out(b.url, b.source) : b.source)))));
  put('breaches', d.breaches, (b) => row('Data breaches', table({ columns: ['Date', 'Breach', 'What was exposed', 'Source'], rows: b.map((x) => [day(x.date), x.title, x.detail || 'Not stated', x.source]), caption: 'Breaches that include this address' }), h('p', { class: 'muted' }, 'Footprint shows which breaches list the address. It never shows leaked passwords or records.')));
  put('mentions', d.mentions, (m) => row('Leak and breach lists', table({ columns: ['Date', 'Title', 'Keyword found in', 'Details'], rows: m.map((x) => [x.date ? day(x.date) : '', x.title, x.where, x.detail || '']), caption: 'Entries that contain the keyword' })));
  put('accounts', d.accounts, (a) => row(`Accounts (${a.length})`, accounts(a)));
  const dates = [d.oldest && ['Oldest account', d.oldest.created, d.oldest], d.latest && ['Latest activity', d.latest.seen, d.latest]].filter(Boolean);
  put('dates', dates, (x) => row('Dates', h('ul', { class: 'plain' }, x.map(([label, date, a]) => h('li', {}, `${label}: `, h('strong', {}, day(date)), ' on ', a.url ? out(a.url, a.name) : a.name)))));
  put('charts', d.charts, (c) => row('Activity', c.map(hoursChart)));
  put('tables', d.tables, (t) => row('Transactions', t.map((x) => table({ ...x, caption: x.title }))));
  put('ideas', d.ideas, (i) => row('Usernames to try', h('p', { class: 'muted' }, 'Common ways to turn this name into a username. They may belong to anyone.'), h('div', { class: 'chips' }, i.filter((p) => meta.types.includes(p.type)).map((p) => chip({ type: p.type, value: p.value }, { icon: false })))));
  const found = list.some(([name]) => !['people', 'ideas'].includes(name) && !(name === 'facts' && d.facts.every((f) => f.state !== 'ok')));
  if (!found && !running) list.unshift(['nothing', rec.summary, () => nothing(rec)]);
  if (!list.length && running) list.push(['wait', true, () => h('p', { class: 'muted' }, 'Answers appear here as the sources reply.')]);
  put('manual', d.manual, (m) => row('Look yourself', manualLinks(m)));
  sections(root, list);
}
