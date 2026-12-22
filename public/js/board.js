// The board: drag what you found around, link it and keep notes. It is saved on the server after every change.
import { button, confirmDelete, copy, count, dialog, download, h, icon, iconButton, menu, out, plural, s, toast } from './dom.js';
import { itemIcon, mergeBoard, problem, searchFor, word } from './actions.js';
import { nodeId } from './digest.js';
import { ICONS } from './icons.js';
import { api, meta, settings, typeLabel } from './store.js';

const HEIGHT = 46;
const KINDS = () => [...meta.types, 'account', 'place', 'company', 'note'];
const kindLabel = (t) => (meta.types.includes(t) ? typeLabel(t) : { account: 'Account', place: 'Place', company: 'Company', note: 'Note' }[t] || t);
const short = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const pen = document.createElement('canvas').getContext('2d');
const sizes = new Map();
function textWidth(text, font) {
  const k = font + text;
  if (!sizes.has(k)) {
    pen.font = font;
    sizes.set(k, pen.measureText(text).width);
  }
  return sizes.get(k);
}
const topLine = (n) => short(n.sub || kindLabel(n.type), 26);
const mainLine = (n) => short(n.label, 24);
const widthOf = (n) => 58 + Math.max(36, textWidth(topLine(n), '11px Plex, sans-serif'), textWidth(mainLine(n), '600 14px Plex, sans-serif'));

/** Spread items so linked ones sit close together and none overlap. */
export function arrange(nodes, edges) {
  if (nodes.length < 2) return;
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  const links = edges.map((e) => [at.get(e.from), at.get(e.to)]).filter(([a, b]) => a !== undefined && b !== undefined);
  const degree = nodes.map((_, i) => links.filter((l) => l.includes(i)).length);
  // Start on a spiral with the most linked item in the middle, so the result does not depend on the old places.
  const order = nodes.map((_, i) => i).sort((a, b) => degree[b] - degree[a]);
  const pos = [];
  order.forEach((i, k) => (pos[i] = [Math.cos(k * 2.4) * 90 * Math.sqrt(k), Math.sin(k * 2.4) * 60 * Math.sqrt(k)]));
  const reach = 190;
  const rounds = nodes.length > 400 ? 60 : 220;
  for (let round = 0; round < rounds; round++) {
    const heat = 60 * (1 - round / rounds) + 2;
    const push = pos.map(() => [0, 0]);
    for (let a = 0; a < pos.length; a++) {
      for (let b = a + 1; b < pos.length; b++) {
        const dx = pos[a][0] - pos[b][0] || 0.1 * (a - b);
        const dy = (pos[a][1] - pos[b][1]) * 1.9 || 0.1; // items are wider than tall
        const d2 = dx * dx + dy * dy;
        if (d2 > 1e6) continue;
        const f = (reach * reach) / d2;
        push[a][0] += dx * f;
        push[a][1] += dy * f * 0.6;
        push[b][0] -= dx * f;
        push[b][1] -= dy * f * 0.6;
      }
    }
    for (const [a, b] of links) {
      const dx = pos[a][0] - pos[b][0];
      const dy = pos[a][1] - pos[b][1];
      const f = Math.hypot(dx, dy) / reach / Math.sqrt(Math.min(degree[a], degree[b]) || 1);
      push[a][0] -= dx * f;
      push[a][1] -= dy * f;
      push[b][0] += dx * f;
      push[b][1] += dy * f;
    }
    pos.forEach((p, i) => {
      push[i][0] -= p[0] * 0.04;
      push[i][1] -= p[1] * 0.04;
      const size = Math.hypot(...push[i]) || 1;
      p[0] += (push[i][0] / size) * Math.min(size, heat);
      p[1] += (push[i][1] / size) * Math.min(size, heat);
    });
  }
  // Move apart whatever still overlaps.
  for (let round = 0; round < 80; round++) {
    let moved = false;
    for (let a = 0; a < pos.length; a++) {
      for (let b = a + 1; b < pos.length; b++) {
        const gapX = (widthOf(nodes[a]) + widthOf(nodes[b])) / 2 + 22 - Math.abs(pos[a][0] - pos[b][0]);
        const gapY = HEIGHT + 24 - Math.abs(pos[a][1] - pos[b][1]);
        if (gapX <= 0 || gapY <= 0) continue;
        moved = true;
        const axis = gapX < gapY ? 0 : 1;
        const half = (Math.min(gapX, gapY) / 2 + 0.5) * (pos[a][axis] < pos[b][axis] ? -1 : 1);
        pos[a][axis] += half;
        pos[b][axis] -= half;
      }
    }
    if (!moved) break;
  }
  nodes.forEach((n, i) => ([n.x, n.y] = pos[i].map(Math.round)));
}

export default async function page({ main, title, current }) {
  title('Board', true);
  const [board] = await Promise.all([api('/board'), document.fonts.load('600 14px Plex'), document.fonts.load('11px Plex')]);
  if (!current()) return null;
  main.classList.add('full');

  let picked = null; // { node } or { edge }
  let linking = null; // the item a new link starts from
  let view = { x: 0, y: 0, k: 1 };
  const undo = [];
  const nodeEls = new Map();
  const edgeEls = new Map();
  const byId = () => new Map(board.nodes.map((n) => [n.id, n]));

  const edgeLayer = s('g');
  const nodeLayer = s('g');
  const world = s('g', {}, edgeLayer, nodeLayer);
  const canvas = s('svg', { class: 'canvas', role: 'group', 'aria-label': 'Board' }, world);
  const panel = h('aside', { class: 'panel', 'aria-label': 'Selected item' });
  const hint = h('p', { class: 'hint', role: 'status', hidden: true });
  const empty = h('div', { class: 'empty', hidden: true }, h('h1', {}, 'Your board is empty'), h('p', {}, 'Use “Add to board” on any search or result, or add an item yourself. Drag items around, link them and keep notes on what you have confirmed.'), button('Add an item', () => edit(), { icon: 'plus', kind: 'main' }));

  // ---- saving and undo
  let timer = 0;
  const store = () => api('/board', 'PUT', board).catch(problem);
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      store();
    }, 600);
  };
  const snapshot = () => JSON.stringify({ nodes: board.nodes, edges: board.edges });
  /** Run a change so that it is saved and can be undone. */
  function change(run) {
    const before = snapshot();
    run();
    if (snapshot() === before) return;
    undo.push(before);
    if (undo.length > 60) undo.shift();
    draw();
    save();
  }
  function goBack() {
    const last = undo.pop();
    if (!last) return toast('Nothing to undo');
    Object.assign(board, JSON.parse(last));
    pick(null);
    draw();
    save();
  }

  // ---- drawing
  const move = () => world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  function toWorld(e) {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k];
  }
  function zoom(by, cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2) {
    const k = Math.min(2.5, Math.max(0.15, view.k * by));
    view = { k, x: cx - ((cx - view.x) / view.k) * k, y: cy - ((cy - view.y) / view.k) * k };
    move();
  }
  function bounds(nodes) {
    const xs = nodes.flatMap((n) => [n.x - widthOf(n) / 2, n.x + widthOf(n) / 2]);
    const ys = nodes.flatMap((n) => [n.y - HEIGHT / 2, n.y + HEIGHT / 2]);
    return { x: Math.min(...xs) - 30, y: Math.min(...ys) - 30, w: Math.max(...xs) - Math.min(...xs) + 60, h: Math.max(...ys) - Math.min(...ys) + 60 };
  }
  function fit() {
    if (!board.nodes.length) return;
    const b = bounds(board.nodes);
    const bar = canvas.parentNode.querySelector('.tools').offsetHeight + 12; // keep clear of the tools
    const k = Math.min(1.15, Math.max(0.15, Math.min(canvas.clientWidth / b.w, (canvas.clientHeight - bar) / b.h)));
    view = { k, x: (canvas.clientWidth - b.w * k) / 2 - b.x * k, y: bar + (canvas.clientHeight - bar - b.h * k) / 2 - b.y * k };
    move();
  }

  function drawNode(n) {
    const w = widthOf(n);
    const links = board.edges.filter((e) => e.from === n.id || e.to === n.id).length;
    const picture = settings.pictures && !settings.calm && /^https?:\/\//.test(n.image || '') && s('image', { href: n.image, x: -w / 2 + 7, y: -16, width: 32, height: 32, preserveAspectRatio: 'xMidYMid slice', class: 'pic', onerror: (e) => e.target.remove() });
    return s('g', { class: `node ${n.type}`, tabindex: 0, role: 'button', 'data-id': n.id, 'aria-label': `${kindLabel(n.type)}: ${n.label}. ${plural(links, 'link')}.${n.note ? ` Note: ${n.note}` : ''}` },
      s('title', {}, n.note ? `${n.label}\n${n.note}` : n.label),
      s('rect', { x: -w / 2, y: -HEIGHT / 2, width: w, height: HEIGHT, rx: 7 }),
      s('g', { class: 'glyph', transform: `translate(${-w / 2 + 14} -9) scale(.75)` }, (ICONS[itemIcon(n.type)] || []).map(([tag, attrs]) => s(tag, attrs))),
      picture,
      s('text', { class: 'kind', x: -w / 2 + 44, y: -5 }, topLine(n)),
      s('text', { class: 'label', x: -w / 2 + 44, y: 12 }, mainLine(n)),
      n.note && s('circle', { class: 'noted', cx: w / 2 - 9, cy: -HEIGHT / 2 + 9, r: 4 }));
  }
  function placeEdge(e, nodes) {
    const { line, hit, text } = edgeEls.get(e);
    const a = nodes.get(e.from);
    const b = nodes.get(e.to);
    for (const l of [line, hit]) for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y]]) l.setAttribute(k, v);
    text.setAttribute('x', (a.x + b.x) / 2);
    text.setAttribute('y', (a.y + b.y) / 2 - 4);
  }
  function draw() {
    const nodes = byId();
    board.edges = board.edges.filter((e) => nodes.has(e.from) && nodes.has(e.to));
    const focus = document.activeElement?.dataset?.id;
    edgeEls.clear();
    nodeEls.clear();
    edgeLayer.replaceChildren(...board.edges.map((e) => {
      const el = { line: s('line'), hit: s('line', { class: 'hit' }), text: s('text', { class: 'edge-label', 'text-anchor': 'middle' }, short(e.label || '', 28)) };
      edgeEls.set(e, el);
      placeEdge(e, nodes);
      return s('g', { class: `edge${picked?.edge === e ? ' picked' : ''}` }, el.line, el.hit, el.text);
    }));
    nodeLayer.replaceChildren(...board.nodes.map((n) => {
      const el = drawNode(n);
      el.setAttribute('transform', `translate(${n.x} ${n.y})`);
      if (picked?.node === n) el.classList.add('picked');
      if (linking === n) el.classList.add('linking');
      nodeEls.set(n.id, el);
      return el;
    }));
    empty.hidden = board.nodes.length > 0;
    canvas.setAttribute('aria-label', `Board with ${plural(board.nodes.length, 'item')} and ${plural(board.edges.length, 'link')}`);
    if (focus) nodeEls.get(focus)?.focus({ preventScroll: true });
  }

  // ---- selecting
  function pick(what) {
    picked = what;
    if (what) stopLinking();
    for (const [id, el] of nodeEls) el.classList.toggle('picked', id === what?.node?.id);
    for (const [e, el] of edgeEls) el.line.parentNode.classList.toggle('picked', e === what?.edge);
    drawPanel();
  }
  function startLinking(n) {
    pick(null);
    linking = n;
    nodeEls.get(n.id)?.classList.add('linking');
    hint.textContent = `Select the item to link to “${short(n.label, 40)}”. Press Esc to cancel.`;
    hint.hidden = false;
  }
  function stopLinking() {
    if (linking) nodeEls.get(linking.id)?.classList.remove('linking');
    linking = null;
    hint.hidden = true;
  }
  function select(n) {
    if (!linking) return pick({ node: n });
    const from = linking;
    stopLinking();
    if (from === n) return;
    if (board.edges.some((e) => (e.from === n.id && e.to === from.id) || (e.to === n.id && e.from === from.id))) return toast('These are already linked');
    const edge = { from: from.id, to: n.id, label: '' };
    change(() => board.edges.push(edge));
    pick({ edge });
    panel.querySelector('input')?.focus();
  }
  function remove(what) {
    change(() => {
      if (what.edge) board.edges = board.edges.filter((e) => e !== what.edge);
      else {
        board.nodes = board.nodes.filter((n) => n !== what.node);
        board.edges = board.edges.filter((e) => e.from !== what.node.id && e.to !== what.node.id);
      }
    });
    pick(null);
    toast(what.edge ? 'Link removed' : 'Item removed', { label: 'Undo', run: goBack });
  }

  function drawPanel() {
    panel.replaceChildren();
    panel.hidden = !picked;
    if (!picked) return;
    const nodes = byId();
    const close = iconButton('x', 'Close', () => pick(null));
    if (picked.edge) {
      const e = picked.edge;
      const label = h('input', { value: e.label || '', maxlength: 60, placeholder: 'For example: same photo', onchange: () => change(() => (e.label = label.value.trim())) });
      panel.append(h('header', {}, h('h2', {}, 'Link'), close), h('p', {}, nodes.get(e.from)?.label, h('br'), h('span', { class: 'muted' }, 'and '), nodes.get(e.to)?.label),
        h('label', { class: 'field' }, h('span', {}, 'How they are linked'), label), button('Remove link', () => remove({ edge: e }), { icon: 'unlink', kind: 'quiet' }));
      return;
    }
    const n = picked.node;
    const note = h('textarea', { rows: 4, maxlength: 2000, placeholder: 'What have you confirmed, and how?', onchange: () => change(() => (n.note = note.value.trim() || undefined)) });
    note.value = n.note || '';
    const linked = board.edges.filter((e) => e.from === n.id || e.to === n.id);
    panel.append(...[
      h('header', {}, h('div', {}, h('h2', {}, n.label), h('p', { class: 'muted' }, n.sub ? `${n.sub}, ${kindLabel(n.type).toLowerCase()}` : kindLabel(n.type))), close),
      h('div', { class: 'row' },
        meta.types.includes(n.type) && (n.type !== 'image' || /^https?:/.test(n.value)) && button(`Search this ${word(n.type)}`, () => searchFor(n.type, n.value), { icon: 'search', kind: 'main' }),
        n.url && out(n.url, [icon('external', 16), 'Open'], { class: 'btn' }),
        button('Link to…', () => startLinking(n), { icon: 'link' }),
        button('Copy', () => copy(n.type === 'account' ? n.url || n.label : n.value), { icon: 'copy' })),
      h('label', { class: 'field' }, h('span', {}, 'Your notes'), note),
      linked.length > 0 && h('div', {}, h('h3', {}, `Linked to ${plural(linked.length, 'item')}`), h('ul', { class: 'plain' }, linked.slice(0, 40).map((e) => {
        const other = nodes.get(e.from === n.id ? e.to : e.from);
        return h('li', {}, h('button', { type: 'button', class: 'textlink', onclick: () => pick({ node: other }) }, other.label), e.label && h('span', { class: 'muted' }, ` ${e.label}`));
      }))),
      h('div', { class: 'row' }, button('Edit', () => edit(n), { icon: 'pencil' }), button('Remove', () => remove({ node: n }), { icon: 'trash', kind: 'quiet' })),
    ].filter(Boolean));
  }

  /** Add an item, or change one. */
  async function edit(n) {
    const type = h('select', {}, KINDS().filter((t) => t !== 'image').map((t) => h('option', { value: t, selected: t === (n?.type || 'username') }, kindLabel(t))));
    const text = h('input', { required: true, autofocus: true, maxlength: 200, value: n?.label || '' });
    const answer = await dialog({ title: n ? 'Edit item' : 'Add an item', body: [h('label', { class: 'field' }, h('span', {}, 'Kind'), type), h('label', { class: 'field' }, h('span', {}, 'Text'), text)], actions: [{ label: 'Cancel', value: '' }, { label: n ? 'Save' : 'Add', value: 'ok', kind: 'main' }] });
    const value = text.value.trim();
    if (answer !== 'ok' || !value) return;
    if (n) {
      change(() => {
        Object.assign(n, n.type === type.value && n.type === 'account' ? { label: value } : { type: type.value, label: value, value });
      });
      return pick({ node: n });
    }
    const id = type.value === 'note' ? `note:${Date.now().toString(36)}` : nodeId(type.value, value);
    if (board.nodes.some((x) => x.id === id)) return toast('That is already on the board');
    const [x, y] = toWorld({ clientX: canvas.getBoundingClientRect().left + canvas.clientWidth / 2, clientY: canvas.getBoundingClientRect().top + canvas.clientHeight / 2 });
    const spot = [Math.round(x), Math.round(y)];
    while (board.nodes.some((o) => Math.abs(o.x - spot[0]) < 190 && Math.abs(o.y - spot[1]) < 60)) spot[1] += 70;
    const made = { id, type: type.value, value, label: value, x: spot[0], y: spot[1] };
    change(() => board.nodes.push(made));
    pick({ node: made });
  }

  // ---- mouse, touch and keyboard
  const touches = new Map();
  let drag = null;
  let pinch = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    touches.set(e.pointerId, e);
    canvas.setPointerCapture(e.pointerId);
    const n = board.nodes.find((x) => x.id === e.target.closest?.('.node')?.dataset.id);
    drag = touches.size > 1 ? null : { n, edge: Boolean(e.target.closest?.('.edge')), x: e.clientX, y: e.clientY, from: n ? { x: n.x, y: n.y } : { ...view }, before: snapshot(), moved: false };
    pinch = 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, e);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      const wide = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const r = canvas.getBoundingClientRect();
      if (pinch) zoom(wide / pinch, (a.clientX + b.clientX) / 2 - r.left, (a.clientY + b.clientY) / 2 - r.top);
      pinch = wide;
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (!drag.n) {
      view.x = drag.from.x + dx;
      view.y = drag.from.y + dy;
      return move();
    }
    drag.n.x = Math.round(drag.from.x + dx / view.k);
    drag.n.y = Math.round(drag.from.y + dy / view.k);
    nodeEls.get(drag.n.id).setAttribute('transform', `translate(${drag.n.x} ${drag.n.y})`);
    const nodes = byId();
    for (const edge of board.edges) if (edge.from === drag.n.id || edge.to === drag.n.id) placeEdge(edge, nodes);
  });
  const release = (e) => {
    touches.delete(e.pointerId);
    const d = drag;
    drag = null;
    if (!d || e.type === 'pointercancel') return;
    if (d.moved && d.n) {
      undo.push(d.before);
      save();
    } else if (!d.moved) {
      if (d.n) {
        select(d.n);
        nodeEls.get(d.n.id)?.focus({ preventScroll: true });
      } else if (!d.edge) {
        stopLinking();
        pick(null);
      } else pick({ edge: board.edges.find((x) => edgeEls.get(x).line.parentNode === document.elementFromPoint(e.clientX, e.clientY)?.closest('.edge')) || null });
    }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const n = board.nodes.find((x) => x.id === e.target.dataset?.id);
    if (!n) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step) change(() => ((n.x += step[0] * 20), (n.y += step[1] * 20)));
    else if (e.key === 'Enter' || e.key === ' ') select(n);
    else if (e.key === 'Delete' || e.key === 'Backspace') remove({ node: n });
    else return;
    e.preventDefault();
  });
  const keys = (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.querySelector('dialog[open], .menu');
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) linking ? stopLinking() : pick(null);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
      e.preventDefault();
      goBack();
    }
  };
  addEventListener('keydown', keys);

  // ---- files
  /** A stand-alone drawing of the board, with today's colours written into it. */
  function drawing() {
    const b = bounds(board.nodes);
    const probe = document.body.appendChild(h('i', { hidden: true }));
    const c = (name) => {
      probe.style.color = `var(--${name})`;
      return getComputedStyle(probe).color; // the colour in use now, light or dark
    };
    const copyOf = world.cloneNode(true);
    copyOf.removeAttribute('transform');
    copyOf.querySelectorAll('image, .hit, title').forEach((x) => x.remove());
    copyOf.querySelectorAll('.picked, .linking').forEach((x) => x.classList.remove('picked', 'linking'));
    const style = `text{font-family:'IBM Plex Sans',system-ui,sans-serif;fill:${c('ink')}}.kind,.edge-label{font-size:11px;fill:${c('ink2')}}.label{font-size:14px;font-weight:600}.node>rect{fill:${c('panel')};stroke:${c('edge')}}.glyph{fill:none;stroke:${c('ink2')};stroke-width:2;stroke-linecap:round;stroke-linejoin:round}line{stroke:${c('edge')};stroke-width:1.5}.noted{fill:${c('mark')}}`;
    const bg = c('bg');
    probe.remove();
    const svg = s('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: `${b.x} ${b.y} ${b.w} ${b.h}`, width: Math.round(b.w), height: Math.round(b.h) }, s('style', {}, style), s('rect', { x: b.x, y: b.y, width: b.w, height: b.h, style: { fill: bg, stroke: 'none' } }), copyOf);
    return { text: new XMLSerializer().serializeToString(svg), w: b.w, h: b.h };
  }
  async function savePng() {
    const d = drawing();
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(d.text)}`;
    await img.decode();
    const scale = Math.min(2, 8000 / Math.max(d.w, d.h));
    const c = h('canvas', { width: Math.round(d.w * scale), height: Math.round(d.h * scale) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    c.toBlob((blob) => (blob ? download('footprint-board.png', 'image/png', blob) : toast('The picture could not be made')));
  }
  function load() {
    const file = h('input', { type: 'file', accept: '.json,application/json', onchange: async () => {
      try {
        const data = JSON.parse(await file.files[0].text());
        const text = (v, n) => (v === undefined || v === null ? undefined : String(v).slice(0, n));
        const nodes = data.nodes.filter((n) => n && n.id && n.label).map((n) => ({ id: text(n.id, 400), type: text(n.type, 20) || 'note', value: text(n.value ?? n.label, 400), label: text(n.label, 200), sub: text(n.sub, 80), url: text(n.url, 600), image: text(n.image, 600), note: text(n.note, 2000), x: Number(n.x) || 0, y: Number(n.y) || 0 }));
        const edges = data.edges.map((e) => ({ from: text(e.from, 400), to: text(e.to, 400), label: text(e.label, 60) }));
        let added = 0;
        change(() => (added = mergeBoard(board, { nodes, edges })));
        fit();
        toast(added ? `Added ${plural(added, 'item')} from the file` : 'Everything in that file is already on the board');
      } catch {
        toast('That file is not a saved Footprint board');
      }
    } });
    file.click();
  }
  const filled = (run) => () => (board.nodes.length ? run() : toast('The board is empty'));
  const files = button('File', () => menu(files, [
    { label: 'Save as a picture (PNG)', icon: 'image', run: filled(() => savePng().catch(() => toast('The picture could not be made'))) },
    { label: 'Save as a drawing (SVG)', icon: 'scan', run: filled(() => download('footprint-board.svg', 'image/svg+xml', drawing().text)) },
    { label: 'Save the board (JSON)', icon: 'braces', run: filled(() => download('footprint-board.json', 'application/json', JSON.stringify({ nodes: board.nodes, edges: board.edges }, null, 2))) },
    { label: 'Add from a saved board', icon: 'upload', run: load },
    { label: 'Clear the board', icon: 'trash', run: filled(async () => {
      if (await confirmDelete('Clear the board?', `${board.nodes.length === 1 ? 'The item and its notes are' : `All ${count(board.nodes.length)} items and their notes are`} removed. You can undo this until you leave the page.`, 'Clear')) {
        change(() => Object.assign(board, { nodes: [], edges: [] }));
        pick(null);
      }
    }) },
  ]), { icon: 'download', 'aria-haspopup': 'menu' });

  main.replaceChildren(h('div', { class: 'board' },
    h('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Board tools' },
      button('Add', () => edit(), { icon: 'plus' }),
      button('Arrange', filled(() => { change(() => arrange(board.nodes, board.edges)); fit(); }), { icon: 'tidy' }),
      button('Undo', goBack, { icon: 'undo' }), files,
      h('span', { class: 'group' }, iconButton('minus', 'Zoom out', () => zoom(1 / 1.25)), iconButton('plus', 'Zoom in', () => zoom(1.25)), iconButton('fit', 'Show everything', fit))),
    canvas, hint, empty, panel));
  drawPanel();
  draw();
  fit();
  return {
    leave: () => {
      removeEventListener('keydown', keys);
      main.classList.remove('full');
      if (timer) {
        clearTimeout(timer);
        store();
      }
    },
  };
}
