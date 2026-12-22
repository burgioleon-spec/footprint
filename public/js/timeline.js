// Dated things in a search: a chart of how many per year, then the list.
import { day, h, icon, out, plural, sections } from './dom.js';
import { bars } from './cards.js';
import { eventsOf } from './digest.js';

const KINDS = { created: ['Accounts created', 'plus'], seen: ['Last activity', 'clock'], event: ['Other dates', 'calendar'] };
const yearOf = (e) => Number(e.date.slice(0, 4));

function entry(e, year) {
  const title = e.kind === 'event' ? e.title : `${e.source}: ${e.title.toLowerCase()}`;
  const about = [e.kind === 'event' && e.source, e.who, e.detail?.slice(0, 220)].filter(Boolean).join('. ');
  return h('li', { class: e.kind },
    h('time', { datetime: e.date }, day(e.date).replace(new RegExp(`[, ]*${year}`), '')),
    icon(KINDS[e.kind][1], 16),
    h('div', {}, h('p', {}, h('strong', {}, title)), h('p', { class: 'muted' }, about, ' ', e.url && out(e.url, 'Open'))));
}

export function timelineView(root, rec) {
  const show = new Set(Object.keys(KINDS));
  const picks = h('div', { class: 'row' });
  const body = h('div', { class: 'view' });
  root.replaceChildren(picks, body);

  function update() {
    const all = eventsOf(rec);
    const kinds = Object.keys(KINDS).filter((k) => all.some((e) => e.kind === k));
    sections(picks, kinds.length > 1 ? kinds.map((k) => [k, all.filter((e) => e.kind === k).length, (n) => {
      const box = h('input', { type: 'checkbox', checked: show.has(k), onchange: () => {
        box.checked ? show.add(k) : show.delete(k);
        update();
      } });
      return h('label', { class: 'check inline' }, box, h('span', {}, `${KINDS[k][0]} (${n})`));
    }]) : []);
    const events = all.filter((e) => show.has(e.kind));
    if (!events.length) {
      sections(body, [['none', rec.status, () => h('p', { class: 'muted' }, all.length ? 'Tick at least one kind of date.' : rec.status === 'running' ? 'Dates appear here as the sources reply.' : 'No source gave a date for this search.')]]);
      return;
    }
    const from = yearOf(events[0]);
    const to = yearOf(events[events.length - 1]);
    const list = [];
    if (to > from) {
      // Over a long span one bar stands for several years, so that the bars stay wide enough to read and to tap.
      const size = [1, 5, 10, 25, 50].find((n) => (to - from) / n < 40) || 100;
      const first = Math.floor(from / size) * size;
      const starts = Array.from({ length: Math.floor((to - first) / size) + 1 }, (_, n) => first + n * size);
      const within = (n) => events.filter((e) => yearOf(e) >= starts[n] && yearOf(e) < starts[n] + size);
      const values = starts.map((_, n) => within(n).length);
      const step = Math.ceil(starts.length / 8);
      list.push(['chart', [size, first, values], () => bars({
        values, names: starts.map((y) => (size > 1 ? `${y} to ${y + size - 1}` : String(y))), label: size > 1 ? `Dates per ${size} years` : 'Dates per year', unit: 'date', note: `Select a bar to jump to ${size > 1 ? 'those years' : 'that year'}.`,
        ticks: starts.map((y, n) => [n, String(y)]).filter(([n]) => n % step === 0),
        onpick: (n) => document.getElementById(`year-${yearOf(within(n)[0])}`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }),
      })]);
    }
    for (const y of new Set(events.map(yearOf))) {
      list.push([`y${y}`, events.filter((e) => yearOf(e) === y), (rows) => h('section', { class: 'year', id: `year-${y}` }, h('h2', {}, y), h('ol', {}, rows.map((e) => entry(e, y))))]);
    }
    list.push(['note', plural(events.length, 'date'), (n) => h('p', { class: 'muted' }, `${n}, all in UTC.`)]);
    sections(body, list);
  }
  update();
  return { update };
}
