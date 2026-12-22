// The results tab: one card per find, with filters, and a list of the sources that gave nothing.
import { h, plural } from './dom.js';
import { card } from './cards.js';
import { STATUS } from './export.js';

const SORTS = {
  arrival: ['Order found', () => 0],
  name: ['Source name', (a, b) => a.r.name.localeCompare(b.r.name)],
  category: ['Category', (a, b) => a.r.category.localeCompare(b.r.category) || a.r.name.localeCompare(b.r.name)],
  oldest: ['Oldest account first', (a, b) => (a.f.timeline.registered_date || '9').localeCompare(b.f.timeline.registered_date || '9')],
  latest: ['Latest activity first', (a, b) => (b.f.timeline.last_seen_date || '').localeCompare(a.f.timeline.last_seen_date || '')],
};

export function resultsView(root, rec, status) {
  let show = STATUS[status] ? status : 'found';
  const items = []; // { r, f, el, text }
  let used = 0; // how many results have been turned into cards
  const text = h('input', { type: 'search', placeholder: 'Filter these results', 'aria-label': 'Filter these results', oninput: () => arrange() });
  const category = h('select', { 'aria-label': 'Category', onchange: () => arrange() });
  const sort = h('select', { 'aria-label': 'Sort by', onchange: () => arrange() }, Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k }, label)));
  const weak = h('input', { type: 'checkbox', onchange: () => arrange() });
  const tabs = h('div', { class: 'segments', role: 'group', 'aria-label': 'Which sources to show' });
  const grid = h('div', { class: 'grid' });
  const list = h('ul', { class: 'rows' });
  const message = h('p', { class: 'muted', role: 'status' });
  const weakBox = h('label', { class: 'check' }, weak, h('span', {}, 'Hide “page only” results'));
  const bar = h('div', { class: 'filters' }, text, category, sort, weakBox);
  root.replaceChildren(tabs, bar, message, grid, list);

  function arrange() {
    const q = text.value.trim().toLowerCase();
    const found = show === 'found';
    bar.hidden = !found;
    grid.hidden = !found;
    list.hidden = found;
    if (!found) {
      const rows = rec.results.filter((r) => r.status === show).sort((a, b) => a.name.localeCompare(b.name));
      list.replaceChildren(...rows.map((r) => h('li', {}, h('strong', {}, r.name), h('span', { class: 'muted' }, r.error || r.category))));
      message.textContent = rows.length ? { not_found: 'These sources answered and had nothing for this search.', error: 'These sources did not give a usable answer. That does not mean there is nothing there.', skipped: 'These sources were not asked.' }[show] : 'None.';
      return;
    }
    const ordered = sort.value === 'arrival' ? items : [...items].sort(SORTS[sort.value][1]);
    let visible = 0;
    ordered.forEach((x, n) => {
      const hide = (q && !x.text.includes(q)) || (category.value && x.r.category !== category.value) || (weak.checked && !x.r.reliable_source);
      x.el.hidden = Boolean(hide);
      if (!hide) visible++;
      if (grid.children[n] !== x.el) grid.insertBefore(x.el, grid.children[n] || null);
    });
    message.textContent = !items.length ? (rec.status === 'running' ? 'Answers appear here as the sources reply.' : 'No source found anything.') : visible < items.length ? `Showing ${visible} of ${plural(items.length, 'result')}` : '';
  }

  function update() {
    for (; used < rec.results.length; used++) {
      const r = rec.results[used];
      if (r.status !== 'found') continue;
      for (const f of r.front_schemas) items.push({ r, f, el: card(rec, r, f), text: `${r.name} ${r.category} ${JSON.stringify([f.title, f.subtitle, f.bio, f.body, f.tags])}`.toLowerCase() });
    }
    const counts = { found: rec.summary.found, not_found: rec.summary.not_found, error: rec.summary.errors, skipped: rec.summary.skipped };
    tabs.replaceChildren(...Object.entries(STATUS).map(([k, label]) => h('button', { type: 'button', 'aria-pressed': String(k === show), onclick: () => {
      show = k;
      update();
      tabs.querySelector('[aria-pressed=true]').focus();
    } }, label, h('span', { class: 'n' }, counts[k]))));
    const cats = [...new Set(items.map((x) => x.r.category))].sort();
    if (category.options.length !== cats.length + 1) {
      const was = category.value;
      category.replaceChildren(h('option', { value: '' }, 'All categories'), ...cats.map((c) => h('option', { value: c }, c)));
      category.value = was;
    }
    weakBox.hidden = !items.some((x) => !x.r.reliable_source);
    arrange();
  }
  update();
  return { update };
}
