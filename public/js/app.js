// Starts the interface: header, open searches, sign-in and page changes.
import { button, dialog, h, icon, iconButton, logo, toast } from './dom.js';
import { SignedOut, TYPE_ICON, Unreachable, api, applyLook, closeAllTabs, closeTab, inPage, loadMeta, meta, onChange, openTabs, record, settings, typeLabel, unsaved } from './store.js';

const PAGES = {
  '': () => import('./home.js'),
  s: () => import('./search.js'),
  board: () => import('./board.js'),
  history: () => import('./history.js'),
  sources: () => import('./sources.js'),
  settings: () => import('./settings.js'),
  api: () => import('./apihelp.js'),
};
if (inPage) delete PAGES.api; // other programs need a server to talk to
const NAV = [['', 'Search', 'search'], ['board', 'Board', 'board'], ['history', 'History', 'clock'], ['sources', 'Sources', 'sources'], ['settings', 'Settings', 'sliders']];

applyLook();
const main = h('main', { id: 'main' });
const nav = h('nav', { class: 'nav', 'aria-label': 'Main' });
const strip = h('nav', { class: 'open', 'aria-label': 'Open searches', hidden: true });
document.body.prepend(h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); (main.querySelector('h1') || main).focus(); } }, 'Skip to the page'),
  h('header', { class: 'top' }, h('a', { class: 'brand', href: '#/' }, logo(), 'Footprint'), nav), strip, main);

const where = () => {
  const [, page = '', ...params] = location.hash.split('/').map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  return { page: PAGES[page] ? page : '', params };
};

function drawNav() {
  const { page } = where();
  nav.replaceChildren(...NAV.map(([id, label, ic]) => h('a', { href: `#/${id}`, 'aria-current': id === page && 'page' }, icon(ic), h('span', {}, label))));
}

// ---- searches that are open in this browser tab
async function close(id) {
  if (unsaved(id) && !(await dialog({ title: 'Close without saving?', body: h('p', {}, 'This search is not saved. Once closed, it is gone.'), actions: [{ label: 'Keep it open', value: '' }, { label: 'Close it', value: 'yes', kind: 'danger' }] }))) return;
  const { page, params } = where();
  const at = openTabs.findIndex((t) => t.id === id);
  closeTab(id);
  if (page === 's' && params[0] === id) location.hash = openTabs.length ? `#/s/${openTabs[Math.min(at, openTabs.length - 1)].id}` : '#/';
}
function drawTabs() {
  const { page, params } = where();
  strip.hidden = !openTabs.length;
  strip.replaceChildren(...openTabs.map((t) => {
    const r = record(t.id);
    const now = page === 's' && params[0] === t.id;
    const running = r?.status === 'running';
    return h('span', { class: `tab${now ? ' now' : ''}` },
      h('a', { href: `#/s/${t.id}`, 'aria-current': now && 'page', title: `${typeLabel(t.type)}: ${t.label}` }, icon(TYPE_ICON[t.type], 15), h('span', {}, t.label), running && h('span', { class: 'part' }, `${Math.round((r.completed / Math.max(1, r.total)) * 100)}%`)),
      iconButton('x', `Close ${t.label}`, () => close(t.id)));
  }), ...(openTabs.length > 2 ? [button('Close all', async () => {
    if (openTabs.some((t) => unsaved(t.id)) && !(await dialog({ title: 'Close every search?', body: h('p', {}, 'At least one of them is not saved and will be gone.'), actions: [{ label: 'Keep them open', value: '' }, { label: 'Close all', value: 'yes', kind: 'danger' }] }))) return;
    closeAllTabs();
    if (where().page === 's') location.hash = '#/';
  }, { kind: 'textlink' })] : []));
  strip.querySelector('.now')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---- pages
function title(text, plain) {
  document.title = !text ? 'Footprint' : `${settings.maskTitle && !plain ? 'Search' : text} - Footprint`;
}

let turn = 0; // goes up with every page change, so a slow page cannot overwrite a newer one
let open = null; // { page, key, leave, update }
async function route() {
  const { page, params } = where();
  drawNav();
  drawTabs();
  if (open && open.page === page && open.key && open.key === params[0]) return open.update(params);
  const mine = ++turn;
  const current = () => mine === turn;
  open?.leave?.();
  const first = open === null;
  open = { page };
  main.setAttribute('aria-busy', 'true');
  try {
    if (!meta.types) await loadMeta();
    if (!current()) return;
    if (!meta.signed_in) return signIn();
    const { default: build } = await PAGES[page]().catch(async (err) => {
      if (!/module/i.test(err.message)) throw err;
      await api('/meta'); // the browser could not get the file; this finds out why
      throw new Unreachable();
    });
    if (!current()) return;
    const made = await build({ main, params, title, current });
    if (!current()) return made?.leave?.();
    open = { page, ...made };
    if (!first) {
      scrollTo(0, 0);
      if (page) main.querySelector('h1[tabindex]')?.focus({ preventScroll: true });
    }
  } catch (err) {
    if (!current() || err instanceof SignedOut) return;
    const away = err instanceof Unreachable;
    title('Problem', true);
    main.classList.remove('full');
    main.replaceChildren(h('div', { class: 'empty' },
      h('h1', { tabindex: -1 }, away ? err.title : 'This page did not load'),
      h('p', { class: !away && 'error' }, away ? err.help : err.message),
      h('div', { class: 'row' }, button('Try again', tryAgain, { kind: 'main' }), !away && h('a', { class: 'btn', href: '#/' }, 'Go to search'))));
    return away;
  } finally {
    if (current()) main.removeAttribute('aria-busy');
  }
}

async function tryAgain() {
  open = null;
  if (!(await route())) return;
  // Two things only a full page load can settle: a file that the browser remembers as failed, and GitHub checking the sign-in.
  const r = await fetch(location.pathname, { redirect: 'manual', cache: 'no-store' }).catch(() => null);
  if (r?.ok || r?.type === 'opaqueredirect') location.reload();
  else toast('Still no answer');
}

function signIn() {
  turn++;
  open?.leave?.();
  open = null;
  title('Sign in', true);
  main.classList.remove('full');
  main.removeAttribute('aria-busy');
  document.body.classList.add('locked');
  const key = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  const error = h('p', { class: 'error', role: 'alert' });
  main.replaceChildren(h('form', { class: 'signin', onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    try {
      await api('/session', 'POST', { key: key.value });
      await loadMeta();
      if (!meta.signed_in) throw new Error('Your browser did not keep the sign-in. Allow cookies for this site, then try again.');
      document.body.classList.remove('locked');
      route();
    } catch (err) {
      error.textContent = err.message;
      key.select();
    }
  } }, icon('lock', 28), h('h1', {}, 'This is a private site'), h('label', { class: 'field' }, h('span', {}, 'Access key'), key), error, h('button', { class: 'main', type: 'submit' }, 'Sign in')));
  key.focus();
}

addEventListener('hashchange', route);
addEventListener('signedout', () => {
  meta.signed_in = false;
  signIn();
});
addEventListener('beforeunload', (e) => {
  if (openTabs.some((t) => unsaved(t.id))) e.preventDefault();
});
let waiting = 0;
onChange(() => {
  waiting ||= setTimeout(() => {
    waiting = 0;
    drawTabs();
  }, 250);
});
route();
