// Result cards, and the small charts and tables used on them.
import { button, copy, h, hideTip, icon, iconButton, menu, out, picture, plural, showTip } from './dom.js';
import { addToBoard, itemIcon, searchFor, valueMenu, word } from './actions.js';
import { cardGraph } from './digest.js';
import { meta, showPictures } from './store.js';

/** A table that scrolls sideways inside its own box when it does not fit. */
export function table({ columns, rows, caption }) {
  return h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': caption || columns.join(', ') },
    h('table', {}, caption && h('caption', {}, caption), h('thead', {}, h('tr', {}, columns.map((c) => h('th', { scope: 'col' }, c)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
}

/**
 * One bar per value. Hover, or focus the chart and use the arrow keys, to read a bar; every value is also in a table.
 * names: what each bar stands for. ticks: [index, text] shown under the chart. onpick: called with the index of a clicked bar.
 */
export function bars({ values, names, label, unit, note, ticks, onpick }) {
  const top = Math.max(1, ...values);
  const read = (i) => [names[i], plural(values[i], unit)];
  const all = values.map((v, i) => {
    const el = h('span', { class: 'bar', role: 'img', tabindex: i ? -1 : 0, 'aria-label': read(i).join(': '), onclick: onpick && v ? () => onpick(i) : undefined }, h('i', { style: { height: v ? `max(3px, ${(v / top) * 100}%)` : '0' } }));
    el.addEventListener('pointerenter', (e) => showTip(el, read(i), e));
    el.addEventListener('pointerleave', hideTip);
    el.addEventListener('focus', () => el.matches(':focus-visible') && showTip(el, read(i)));
    el.addEventListener('blur', hideTip);
    return el;
  });
  const plot = h('div', { class: `bars${onpick ? ' jumps' : ''}`, role: 'group', 'aria-label': label, onkeydown: (e) => {
    const at = all.indexOf(document.activeElement);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if ((e.key === 'Enter' || e.key === ' ') && onpick && values[at]) return e.preventDefault(), onpick(at);
    if (to === undefined || !all[to]) return;
    e.preventDefault();
    all[at].tabIndex = -1;
    all[to].tabIndex = 0;
    all[to].focus();
  } }, all);
  const place = (i) => `${((i + 0.5) / values.length) * 100}%`;
  return h('figure', { class: 'chart' },
    h('figcaption', {}, h('strong', {}, label), note && h('span', { class: 'muted' }, note)),
    h('div', { class: 'plot' }, h('span', { class: 'max', 'aria-hidden': 'true' }, top), plot, h('div', { class: 'ticks', 'aria-hidden': 'true' }, ticks.map(([i, t]) => h('span', { style: { left: place(i) } }, t)))),
    h('details', {}, h('summary', {}, 'Show as a table'), table({ columns: ['When', `Number of ${unit}s`], rows: values.map((v, i) => [names[i], v]).filter(([, v]) => v), caption: label })));
}

/** Activity by hour of the day, in UTC. */
export function hoursChart(c) {
  const hour = (n) => `${String(n).padStart(2, '0')}:00`;
  return bars({ values: c.values, names: c.values.map((_, n) => `${hour(n)} to ${hour((n + 1) % 24)} UTC`), label: c.label, unit: 'transaction', note: c.note, ticks: [0, 6, 12, 18].map((n) => [n, hour(n)]) });
}

/** A value with the number of sources that gave it. Opens a menu. */
export function chip(v, { icon: withIcon = true } = {}) {
  const n = v.sources?.length || 0;
  const el = h('button', { type: 'button', class: 'chip', 'aria-haspopup': 'menu', onclick: () => valueMenu(el, v) }, withIcon && icon(itemIcon(v.type), 15), h('span', { class: 'val' }, v.value), n > 1 && h('span', { class: 'n', title: v.sources.map((s) => s.name).join(', ') }, n, h('span', { class: 'offscreen' }, ' sources')));
  return el;
}

/** Text from a profile. Addresses in it are shown but not made clickable. Long text can be opened. */
function longText(text, limit) {
  if (text.length <= limit) return text;
  const rest = h('span', { hidden: true }, text.slice(limit));
  const more = button('Show all', () => {
    rest.hidden = false;
    more.remove();
  }, { kind: 'textlink' });
  return [text.slice(0, limit), rest, ' ', more];
}

const CHECKED_ONLY = 'Footprint only saw that a page exists at this address. Open it to see whose it is.';

/** One card for one account, or one set of facts, from a source. */
export function card(rec, r, f) {
  const pic = showPictures() && picture(f.image, { class: 'face' });
  const isAccount = r.kind === 'account';
  const value = (label, v) => (/^https?:\/\/\S+$/.test(v) ? out(v, v.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')) : longText(v, 180));
  const body = Object.entries(f.body).filter(([k, v]) => !(k === 'Name' && v === f.title));
  const searches = f.pivots.filter((p) => meta.types.includes(p.type));
  const more = iconButton('more', `More for ${r.name}`, () => menu(more, [
    { label: 'Add to board', icon: 'board', run: () => addToBoard(cardGraph(rec, r, f)) },
    f.profile_url && { label: 'Copy address', icon: 'link', run: () => copy(f.profile_url) },
    f.image && meta.types.includes('image') && { label: 'Examine this picture', icon: 'image', run: () => searchFor('image', f.image) },
    { label: 'Copy as text', icon: 'copy', run: () => copy([r.name, f.title, f.bio, ...Object.entries(f.body).map(([k, v]) => `${k}: ${v}`), f.profile_url].filter(Boolean).join('\n')) },
  ]), { 'aria-haspopup': 'menu' });
  const el = h('article', { class: 'card', 'aria-label': `${r.name}${f.title ? `: ${f.title}` : ''}` },
    h('header', {}, pic, h('div', { class: 'who' }, h('h3', {}, f.title || r.name), h('p', { class: 'muted' }, f.title ? `${r.name}, ${r.category.toLowerCase()}` : r.category)), more),
    f.subtitle && h('p', { class: 'muted' }, f.subtitle),
    f.bio && h('p', { class: 'bio' }, longText(f.bio, 280)),
    body.length > 0 && h('dl', {}, body.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, value(k, v))))),
    f.chart?.values && hoursChart(f.chart),
    f.table?.rows?.length > 0 && h('details', { class: 'more' }, h('summary', {}, f.table.title), table({ ...f.table, caption: f.table.title })),
    f.tags.length > 0 && h('p', { class: 'tags' }, f.tags.map((t) => h('span', {}, t.tag))),
    !r.reliable_source && h('p', { class: 'flag' }, icon('info', 16), h('span', {}, CHECKED_ONLY)),
    r.derived && h('p', { class: 'flag' }, icon('link', 16), h('span', {}, `Follow-up search. ${r.from}`)),
    (f.profile_url || f.links.length > 0) && h('p', { class: 'links' }, out(f.profile_url, [isAccount ? 'Open profile' : 'Open page', icon('external', 14)]), f.links.map((l) => out(l.url, [l.label, icon('external', 14)]))),
    searches.length > 0 && h('div', { class: 'next' }, h('p', { class: 'muted' }, 'Search next'), h('div', { class: 'chips' }, searches.slice(0, 12).map((p) => {
      const b = chip({ type: p.type, value: p.value });
      b.title = p.label ? `${p.label} (${word(p.type)})` : word(p.type);
      return b;
    }))));
  return el;
}

/** Links for places that need a person to look. */
export function manualLinks(groups) {
  return h('div', { class: 'manual' }, groups.map((g) => h('div', {}, g.note && h('p', { class: 'muted' }, g.note), h('p', { class: 'links' }, g.links.map((l) => out(l.url, [l.label, icon('external', 14)]))))));
}
