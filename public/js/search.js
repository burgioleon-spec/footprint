// The page for one search: progress while it runs, and its views.
import { button, confirmDelete, copy, h, hideTip, icon, menu, plural, sections, showTip, when } from './dom.js';
import { addToBoard, go, problem } from './actions.js';
import { digest, eventsOf, placesOf, searchGraph } from './digest.js';
import { STATUS, printReport, saveCsv, saveJson } from './export.js';
import { resultsView } from './results.js';
import { drawSummary } from './summary.js';
import { TYPE_ICON, api, onChange, openSearch, pictureAddress, removeSearch, settings } from './store.js';

const VIEWS = {
  summary: ['Summary', (root, rec) => {
    const update = () => drawSummary(root, rec, digest(rec));
    update();
    return { update };
  }],
  results: ['Results', resultsView],
  timeline: ['Timeline', async (root, rec) => (await import('./timeline.js')).timelineView(root, rec)],
  map: ['Map', async (root, rec) => (await import('./map.js')).mapView(root, rec)],
  raw: ['Raw data', rawView],
};

function rawView(root, rec) {
  const update = () => sections(root, [
    ['bar', rec.status, () => h('div', { class: 'row' }, h('p', { class: 'muted grow' }, 'The data each source sent. Long lists and texts are shortened.'), button('Copy everything', () => copy(JSON.stringify(rec, null, 2), 'Copied the whole search as JSON'), { icon: 'copy' }))],
    ...rec.results.filter((r) => r.status === 'found' && r.data).map((r) => [r.module + r.query, 1, () => {
      const d = h('details', { class: 'raw', ontoggle: () => d.open && d.children.length === 1 && d.append(h('pre', { tabindex: 0 }, JSON.stringify(r.data, null, 2))) }, h('summary', {}, r.name, h('span', { class: 'muted' }, r.query)));
      return d;
    }]),
  ]);
  update();
  return { update };
}

/** One tick per source, like the scale laid beside a print: tall means something was found. */
function scale() {
  const ticks = [];
  const el = h('div', { class: 'scale', 'aria-hidden': 'true', onpointerleave: hideTip, onpointermove: (e) => {
    const t = ticks.find((x) => x.el === e.target);
    t?.r ? showTip(t.el, [t.r.name, STATUS[t.r.status]], e) : hideTip();
  } });
  return {
    el,
    update(rec) {
      const total = Math.max(rec.total, rec.results.length);
      while (ticks.length < total) ticks.push({ el: el.appendChild(h('i')) });
      rec.results.forEach((r, n) => {
        if (ticks[n].r) return;
        ticks[n].r = r;
        ticks[n].el.className = r.status;
      });
    },
  };
}

export default async function page({ main, params: [id, view, extra], title, current }) {
  const rec = await openSearch(id);
  if (!current()) return null;
  title(rec.display);

  const ruler = scale();
  const status = h('p', { class: 'status' });
  const spoken = h('p', { class: 'offscreen', role: 'status' });
  const legend = h('div', { class: 'legend' });
  const actions = h('div', { class: 'row actions' });
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Views of this search' });
  const root = h('div', { class: 'view' });
  const shown = rec.type === 'image' && h('img', { class: 'subject', alt: 'The picture that was examined', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() });
  if (shown) pictureAddress(rec).then((src) => (shown.src = src), () => shown.remove());
  main.replaceChildren(
    h('div', { class: 'head' }, shown, h('div', { class: 'grow' }, h('h1', { tabindex: -1 }, rec.display), h('p', { class: 'muted kind' }, icon(TYPE_ICON[rec.type], 17), `${rec.type_label} search, ${when(rec.created_at)}`)), actions),
    ruler.el, status, legend, spoken, tabs, root,
  );

  const again = () => go({ type: rec.type, query: rec.query }).then((failed) => failed.forEach((f) => problem(new Error(f.message))));
  const drop = async () => {
    if (!(await confirmDelete('Delete this search?', 'It is removed from the history, with any uploaded picture. This cannot be undone.'))) return;
    await removeSearch(id).then(() => (location.hash = '#/'), problem);
  };
  const save = button('Export', () => menu(save, [
    { label: 'Print, or save as PDF', icon: 'printer', run: () => printReport(rec) },
    { label: 'Spreadsheet (CSV)', icon: 'table', run: () => saveCsv(rec) },
    { label: 'Everything (JSON)', icon: 'braces', run: () => saveJson(rec) },
  ]), { icon: 'download', 'aria-haspopup': 'menu' });

  let active = null;
  let name = '';
  async function open(next, status) {
    const v = VIEWS[next] ? next : 'summary';
    if (v === name && !status) return;
    name = v;
    active?.leave?.();
    active = null;
    const wait = h('p', { class: 'muted' }, 'Loading…');
    root.replaceChildren(wait);
    tabs.querySelectorAll('a').forEach((a) => {
      if (a.dataset.view !== v) return a.removeAttribute('aria-current');
      a.setAttribute('aria-current', 'page');
      tabs.scrollLeft = a.offsetLeft - tabs.offsetLeft - tabs.clientWidth / 3; // on a narrow screen it may be out of sight
    });
    const made = await VIEWS[v][1](root, rec, status);
    wait.remove();
    if (name === v) active = made;
    else made?.leave?.();
  }

  let drawn = '';
  function draw() {
    const s = rec.summary;
    const running = rec.status === 'running';
    const stamp = `${rec.results.length}|${rec.total}|${rec.status}|${rec.trouble || ''}`;
    if (stamp === drawn) return;
    const first = !drawn;
    drawn = stamp;
    ruler.update(rec);
    const took = Math.max(1, Math.round(rec.elapsed_ms / 1000));
    const state = { running: rec.trouble || `Searching. ${rec.completed} of ${plural(rec.total, 'source')} checked.`, done: `Finished in ${plural(took, 'second')}.`, cancelled: 'Stopped early.', error: `The search failed. ${rec.error || ''}` }[rec.status];
    status.textContent = rec.options?.save === false ? `${state} This search is not saved. Export it if you want to keep it.` : state;
    spoken.textContent = running ? rec.trouble || '' : `${state} ${s.found} sources found something.`;
    legend.replaceChildren(...[['found', s.found, 'found something'], ['not_found', s.not_found, 'found nothing'], ['error', s.errors, 'failed'], ['skipped', s.skipped, 'not checked']].map(([k, n, label]) => h('a', { href: `#/s/${id}/results/${k}` }, h('i', { class: k }), h('span', {}, h('strong', {}, n), ` ${label}`))));
    const cards = rec.results.reduce((n, r) => n + (r.status === 'found' ? r.front_schemas.length : 0), 0);
    const places = placesOf(rec);
    const count = { results: cards, timeline: eventsOf(rec).length, map: places.exact.length + places.named.length };
    const list = Object.entries(VIEWS).filter(([k]) => settings[k] !== false);
    sections(tabs, list.map(([k, [label]]) => [k, count[k] ?? '', (n) => h('a', { href: `#/s/${id}/${k}`, 'data-view': k, 'aria-current': k === name && 'page' }, label, n !== '' && h('span', { class: 'n' }, n))]));
    if (first || !running) {
      actions.replaceChildren(...[
        running && button('Stop', () => api(`/searches/${id}/cancel`, 'POST').catch(problem), { icon: 'stop' }),
        !running && (rec.type !== 'image' || rec.query) && button('Search again', again, { icon: 'redo' }),
        !running && button('Add to board', () => addToBoard(searchGraph(rec)), { icon: 'board' }),
        !running && save,
        !running && button('Delete', drop, { icon: 'trash', kind: 'quiet' }),
      ].filter(Boolean));
    }
    if (!first) active?.update?.();
  }

  // Results can arrive many times a second; draw at most about three times a second.
  let timer = 0;
  const stop = onChange((changed) => {
    if (changed !== id || timer) return;
    timer = setTimeout(() => {
      timer = 0;
      draw();
    }, 300);
  });
  draw();
  await open(view, extra);
  return {
    key: id,
    update: ([, v, x]) => open(v, x),
    leave: () => {
      stop();
      clearTimeout(timer);
      hideTip();
      active?.leave?.();
    },
  };
}
