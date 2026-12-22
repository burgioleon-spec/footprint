// Saved and running searches.
import { confirmDelete, h, icon, iconButton, menu, picture, plural, toast, when } from './dom.js';
import { problem, searchFor } from './actions.js';
import { TYPE_ICON, api, meta, removeAllSearches, removeSearch, showPictures, typeLabel } from './store.js';

export default async function page({ main, title, current }) {
  title('History', true);
  let all = await api('/searches');
  if (!current()) return null;
  const text = h('input', { type: 'search', placeholder: 'Filter by what was searched', 'aria-label': 'Filter by what was searched', oninput: () => draw() });
  const type = h('select', { 'aria-label': 'Kind of search', onchange: () => draw() }, h('option', { value: '' }, 'All kinds'), meta.types.map((t) => h('option', { value: t }, typeLabel(t))));
  const status = h('p', { class: 'muted', role: 'status' });
  const list = h('ul', { class: 'history' });
  const wipe = h('button', { type: 'button', class: 'quiet', onclick: async () => {
    if (!(await confirmDelete('Delete all searches?', `This removes ${plural(all.length, 'search', 'searches')} and any uploaded pictures. This cannot be undone.`, 'Delete all'))) return;
    await removeAllSearches().then(() => ((all = []), draw()), problem);
  } }, icon('trash'), h('span', {}, 'Delete all'));

  function line(s) {
    const more = iconButton('more', `More for ${s.display}`, () => menu(more, [
      s.type !== 'image' && { label: 'Search again', icon: 'redo', run: () => searchFor(s.type, s.query) },
      { label: 'Delete', icon: 'trash', run: async () => {
        if (!(await confirmDelete('Delete this search?', `“${s.display}” is removed, with any uploaded picture. This cannot be undone.`))) return;
        await removeSearch(s.id).then(() => {
          all = all.filter((x) => x.id !== s.id);
          draw();
          toast('Search deleted');
        }, problem);
      } },
    ]), { 'aria-haspopup': 'menu' });
    return h('li', {},
      icon(TYPE_ICON[s.type]),
      h('div', { class: 'grow' }, h('a', { href: `#/s/${s.id}` }, s.display), h('p', { class: 'muted' }, `${s.type_label}, ${when(s.created_at)}`)),
      showPictures() && h('span', { class: 'faces' }, (s.pictures || []).slice(0, 3).map((p) => picture(p))),
      h('span', { class: 'found' }, s.status === 'running' ? 'Running' : s.status === 'cancelled' ? `${s.summary.found} found, stopped early` : `${s.summary.found} found`), more);
  }
  function draw() {
    const q = text.value.trim().toLowerCase();
    const rows = all.filter((s) => (!type.value || s.type === type.value) && (!q || `${s.display} ${s.query}`.toLowerCase().includes(q)));
    list.replaceChildren(...rows.slice(0, 300).map(line));
    status.textContent = !all.length ? 'Finished searches are listed here.' : rows.length > 300 ? `Showing the latest 300 of ${rows.length}. Use the filter to find older ones.` : rows.length === all.length ? plural(all.length, 'search', 'searches') : `${rows.length} of ${plural(all.length, 'search', 'searches')}`;
    wipe.hidden = !all.length;
    text.parentNode.hidden = !all.length;
  }
  main.replaceChildren(h('h1', { tabindex: -1 }, 'History'), h('div', { class: 'filters' }, text, type, wipe), status, list);
  draw();
  return null;
}
