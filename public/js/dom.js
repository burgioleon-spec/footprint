// Page-building helpers. Anything that comes from another site is added as text, never as HTML.
import { ICONS } from './icons.js';

const SVG = 'http://www.w3.org/2000/svg';

function setProps(el, props) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === 'checked' || k === 'value') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return el;
}

export function add(el, ...kids) {
  for (const k of kids.flat(Infinity)) if (k !== undefined && k !== null && k !== false && k !== '') el.append(k);
  return el;
}

/** Replace what is in an element. Leaves out parts that are false or empty, as `h` does. */
export const fill = (el, ...kids) => (el.replaceChildren(), add(el, kids));

/** Create an HTML element: h('a', { href }, 'text', otherElement). */
export const h = (tag, props, ...kids) => add(setProps(document.createElement(tag), props), kids);

/** Create an SVG element. */
export const s = (tag, props, ...kids) => add(setProps(document.createElementNS(SVG, tag), props), kids);

export function icon(name, size = 18) {
  return s('svg', { viewBox: '0 0 24 24', width: size, height: size, class: 'icon', 'aria-hidden': 'true', focusable: 'false' }, (ICONS[name] || []).map(([tag, attrs]) => s(tag, attrs)));
}

/** The Footprint mark: a sole made of data rows. */
export function logo(size = 30) {
  const rows = [[2, 11, 9], [5.6, 8, 15], [9.2, 7, 17], [12.8, 7.8, 15.4], [16.4, 9.8, 11.4], [22, 9.6, 11.8], [25.6, 10.6, 9.6]];
  return s('svg', { viewBox: '0 0 32 32', width: size, height: size, class: 'logo', 'aria-hidden': 'true', focusable: 'false' }, rows.map(([y, x, width]) => s('rect', { x, y, width, height: 2.4, rx: 1.2 })));
}

const isWeb = (url) => /^https?:\/\//i.test(url || '');

/** A link to another site, or nothing when the address is not a web address. */
export const out = (url, label, props = {}) => (isWeb(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', ...props }, label) : null);

/** A picture from another site. It disappears if it cannot be loaded. */
export function picture(url, props = {}) {
  if (!isWeb(url)) return null;
  const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', ...props, onerror: () => (props['data-frame'] ? img.closest(props['data-frame'])?.remove() : img.remove()) });
  img.src = url;
  return img;
}

export function button(label, onclick, { icon: ic, kind = '', ...props } = {}) {
  return h('button', { type: 'button', class: kind, onclick, ...props }, ic && icon(ic), label && h('span', {}, label));
}

/** Icon-only button; the label is read out and shown as a tooltip. */
export const iconButton = (ic, label, onclick, props = {}) => h('button', { type: 'button', class: 'bare', 'aria-label': label, title: label, onclick, ...props }, icon(ic));

// ---------------------------------------------------------------- numbers, dates and words
export const count = (n) => Number(n || 0).toLocaleString();
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
export const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const DAY = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** A date reported by a source. Shown in UTC, so date-only values keep their day. */
export const day = (iso) => (iso ? DAY.format(new Date(iso)) : '');

// ---------------------------------------------------------------- messages, dialogs and menus
export function toast(message, action) {
  let box = document.getElementById('toasts');
  if (!box) document.body.append((box = h('div', { id: 'toasts', role: 'status', popover: 'manual' })));
  const t = h('div', { class: 'toast' }, h('span', {}, message), action && h('button', { type: 'button', onclick: () => { action.run(); t.remove(); } }, action.label));
  box.append(t);
  box.hidePopover?.();
  box.showPopover?.(); // back on top of any open dialog
  setTimeout(() => {
    t.remove();
    if (!box.children.length) box.hidePopover?.();
  }, action ? 8000 : 4000);
}

let dialogs = 0;
/** Ask something. Resolves to the value of the button pressed, or '' when dismissed. */
export function dialog({ title, body, actions = [{ label: 'Close', value: '' }], wide }) {
  return new Promise((resolve) => {
    const id = `dialog-${++dialogs}`;
    const d = h('dialog', { class: wide ? 'wide' : '', 'aria-labelledby': id },
      h('form', { method: 'dialog' }, h('h2', { id }, title), h('div', { class: 'dialog-body' }, body), h('div', { class: 'actions' }, actions.map((a) => h('button', a.kind ? { value: a.value, class: a.kind } : { type: 'button', onclick: () => d.close(a.value) }, a.label)))));
    d.addEventListener('click', (e) => e.target === d && d.close(''));
    d.addEventListener('close', () => {
      resolve(d.returnValue);
      d.remove();
    });
    document.body.append(d);
    d.showModal();
  });
}
export const confirmDelete = async (title, body, label = 'Delete') => (await dialog({ title, body: h('p', {}, body), actions: [{ label: 'Keep', value: '' }, { label, value: 'yes', kind: 'danger' }] })) === 'yes';

/** Open a menu under a button. Items: { label, icon, run } or { label, icon, href }. */
export function menu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const close = () => m.isConnected && m.hidePopover();
  const m = h('div', { class: 'menu', role: 'menu', popover: 'auto' }, items.filter(Boolean).map((i) =>
    i.heading ? h('div', { class: 'menu-heading' }, i.heading)
      : i.href ? out(i.href, [icon(i.icon || 'external', 16), h('span', {}, i.label)], { role: 'menuitem', onclick: close })
        : h('button', { type: 'button', role: 'menuitem', onclick: () => { close(); i.run(); } }, icon(i.icon || 'right', 16), h('span', {}, i.label))));
  document.body.append(m);
  m.showPopover();
  const a = anchor.getBoundingClientRect();
  const w = m.offsetWidth;
  const tall = m.offsetHeight;
  m.style.left = `${Math.max(8, Math.min(a.left, pageWidth() - w - 8))}px`;
  m.style.top = `${a.bottom + 6 + tall > innerHeight && a.top - 6 - tall > 0 ? a.top - 6 - tall : Math.min(a.bottom + 6, Math.max(8, innerHeight - tall - 8))}px`;
  const all = [...m.querySelectorAll('[role=menuitem]')];
  all[0]?.focus();
  m.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const at = all.indexOf(document.activeElement);
    all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (at + step + all.length) % all.length].focus();
  });
  m.addEventListener('toggle', (e) => {
    if (e.newState !== 'closed') return;
    const back = m.contains(document.activeElement) || document.activeElement === document.body;
    m.remove();
    if (back && anchor.isConnected) anchor.focus();
  });
}

// The width of the page without its scroll bar.
const pageWidth = () => document.documentElement.clientWidth;

/** Show a small label next to the pointer (or the focused element). Lines are added as text. */
let tip;
export function showTip(target, lines, event) {
  tip ||= document.body.appendChild(h('div', { class: 'tip', 'aria-hidden': 'true' }));
  tip.replaceChildren(...lines.filter(Boolean).map((l, n) => h(n ? 'span' : 'strong', {}, l)));
  tip.hidden = false;
  const r = target.getBoundingClientRect();
  const x = event?.clientX ?? r.left + r.width / 2;
  tip.style.left = `${Math.max(8, Math.min(x - tip.offsetWidth / 2, pageWidth() - tip.offsetWidth - 8))}px`;
  tip.style.top = `${r.top - tip.offsetHeight - 8 < 4 ? r.bottom + 8 : r.top - tip.offsetHeight - 8}px`;
}
export const hideTip = () => tip && (tip.hidden = true);
addEventListener('scroll', hideTip, { capture: true, passive: true }); // what it points at has moved

export async function copy(text, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The clipboard API needs https or localhost; this older way works elsewhere.
    const box = h('textarea', { class: 'offscreen' });
    box.value = text;
    document.body.append(box);
    box.select();
    document.execCommand('copy');
    box.remove();
  }
  toast(what);
}

export function download(name, type, data) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const signatures = new WeakMap();
/**
 * Update a list of page sections in place. Each section is [name, data, build]; a section is rebuilt only
 * when its data changes, so open menus, focus and scroll position survive while results stream in.
 */
export function sections(root, list) {
  const old = signatures.get(root) || new Map();
  const now = new Map();
  let last = null;
  for (const [name, data, build] of list) {
    const sig = JSON.stringify(data);
    const had = old.get(name);
    let el = had?.el;
    if (!had || had.sig !== sig) {
      const fresh = build(data);
      if (el) el.replaceWith(fresh);
      el = fresh;
    }
    if (last ? last.nextSibling !== el : root.firstChild !== el) last ? last.after(el) : root.prepend(el);
    last = el;
    now.set(name, { sig, el });
  }
  for (const [name, { el }] of old) if (!now.has(name)) el.remove();
  signatures.set(root, now);
}
