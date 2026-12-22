// Every source, what it is used for, and a switch to leave it out.
import { button, count, h, out, plural, toast } from './dom.js';
import { problem } from './actions.js';
import { api, inPage, loadMeta, meta, typeLabel } from './store.js';

export default async function page({ main, title, current }) {
  title('Sources', true);
  const all = await api('/modules');
  if (!current()) return null;
  const text = h('input', { type: 'search', placeholder: 'Filter sources', 'aria-label': 'Filter sources', oninput: () => draw() });
  const type = h('select', { 'aria-label': 'Used for', onchange: () => draw() }, h('option', { value: '' }, 'All kinds of search'), meta.types.map((t) => h('option', { value: t }, typeLabel(t))));
  const state = h('select', { 'aria-label': 'State', onchange: () => draw() }, [['', 'On and off'], ['on', 'Ready to use'], ['off', 'Switched off'], ...(inPage ? [] : [['key', 'Needs a key']])].map(([v, l]) => h('option', { value: v }, l)));
  const status = h('p', { class: 'muted', role: 'status' });
  const list = h('div', { class: 'sources' });

  async function set(modules, enabled) {
    try {
      for (const m of modules.filter((x) => x.enabled !== enabled)) {
        await api(`/modules/${m.id}`, 'PUT', { enabled });
        m.enabled = enabled;
        m.runnable = enabled && !m.missing.length;
      }
      loadMeta().catch(() => {});
    } catch (err) {
      problem(err);
    }
    draw();
  }

  function row(m) {
    const box = h('input', { type: 'checkbox', checked: m.enabled, 'data-id': m.id, onchange: () => set([m], box.checked) });
    return h('li', {}, h('label', { class: 'check' }, box, h('span', {}, h('strong', {}, m.name), h('span', { class: 'muted' }, m.types.map(typeLabel).join(', ')))),
      m.missing.length > 0 && h('span', { class: 'need' }, `Needs ${m.missing.join(' and ')}`),
      !m.reliable && h('span', { class: 'need plain-need' }, 'Page only'));
  }
  function draw() {
    const focus = document.activeElement?.dataset?.id;
    const q = text.value.trim().toLowerCase();
    const rows = all.filter((m) => (!q || `${m.name} ${m.category}`.toLowerCase().includes(q)) && (!type.value || m.types.includes(type.value)) && (!state.value || (state.value === 'on' && m.runnable) || (state.value === 'off' && !m.enabled) || (state.value === 'key' && m.missing.length)));
    const ready = all.filter((m) => m.runnable).length;
    status.textContent = `${ready} of ${plural(all.length, 'source')} are ready.${rows.length < all.length ? ` Showing ${rows.length}.` : ''}`;
    list.replaceChildren(...[...new Set(rows.map((m) => m.category))].sort().map((c) => {
      const group = rows.filter((m) => m.category === c);
      const on = group.some((m) => m.enabled);
      return h('section', { class: 'fact' }, h('div', {}, h('h2', {}, c), button(on ? 'Switch all off' : 'Switch all on', () => set(group, !on).then(() => toast(`${c}: switched ${on ? 'off' : 'on'}`)), { kind: 'textlink' })), h('ul', { class: 'fact-body' }, group.sort((a, b) => a.name.localeCompare(b.name)).map(row)));
    }));
    if (focus) list.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }
  main.replaceChildren(h('h1', { tabindex: -1 }, 'Sources'),
    h('p', { class: 'lead' }, 'Footprint only uses public pages and official interfaces. Untick a source to leave it out of every search. ', inPage
      ? ['This website asks them straight from your browser, so it can only use those that answer web pages. ', out(meta.code, `The full version has ${count(meta.full_version_modules)}`), ' and runs on your own computer.']
      : 'Some need a free or paid key of your own, which goes in the .env file; the README explains how.'),
    h('div', { class: 'filters' }, text, type, state), status, list);
  draw();
  return null;
}
