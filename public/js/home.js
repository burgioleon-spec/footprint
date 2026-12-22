// The start page: the search box, its options and recent searches.
import { add, button, count, day, h, icon, iconButton, plural } from './dom.js';
import { LAWFUL, go, problem, word } from './actions.js';
import { searchOptions } from './settings.js';
import { sole } from './sole.js';
import { TYPE_ICON, api, changeSettings, inPage, meta, settings, typeLabel } from './store.js';

const EXAMPLE = { '': innerWidth < 480 ? 'Email, phone, username…' : 'An email, phone number, username, website…', email: 'name@example.com', phone: '+44 20 7946 0000', username: 'octocat', name: 'Ada Lovelace', image: 'https://example.com/photo.jpg', domain: 'example.com', ip: '192.0.2.1', wallet: '0x…, bc1…, or name.eth', darkweb: 'A company, website or product name' };
const MAX = 15;
const linesOf = (text) => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
const readFile = (file) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => fail(new Error('That file could not be read'));
  r.readAsDataURL(file);
});

let draft = { type: '', text: '' }; // kept while the visitor looks at another page

export default async function page({ main, title, current, params: [presetType, presetText] }) {
  title('');
  if (presetText) draft = { type: meta.types.includes(presetType) ? presetType : '', text: presetText };
  const [modules, recent] = await Promise.all([api('/modules'), api('/searches')]);
  if (!current()) return null;

  const usable = (type) => modules.filter((m) => m.types.includes(type) && m.runnable).length;
  const graphic = sole(modules);
  let image = null; // { name, data }
  let ask = 0;

  const box = h('textarea', { rows: 1, id: 'clue', 'aria-label': 'What to search for', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', oninput: () => typed() });
  const hint = h('p', { class: 'muted hint-line', role: 'status' });
  const error = h('div', { class: 'error', role: 'alert' });
  const submit = h('button', { class: 'main', type: 'submit' }, icon('search'), h('span', {}, 'Search'));
  const lawful = h('input', { type: 'checkbox', checked: settings.lawful, onchange: () => changeSettings({ lawful: lawful.checked }) });
  const picks = h('fieldset', { class: 'picks' }, h('legend', { class: 'offscreen' }, 'Kind of search'), ['', ...meta.types].map((t) => h('label', { class: 'pick' }, h('input', { type: 'radio', name: 'kind', value: t, checked: t === draft.type, onchange: () => choose(t) }), icon(t ? TYPE_ICON[t] : 'scan', 17), h('span', {}, t ? typeLabel(t) : 'Detect'))));

  // ---- pictures: choose, drop or paste one
  const file = h('input', { type: 'file', accept: 'image/*', class: 'offscreen', tabindex: -1, 'aria-hidden': 'true', onchange: () => take(file.files[0]) });
  const drop = h('div', { class: 'drop' });
  function drawDrop() {
    drop.hidden = draft.type !== 'image' && !image;
    drop.replaceChildren(...(image
      ? [h('img', { src: image.data, alt: '' }), h('span', { class: 'grow' }, image.name), iconButton('x', 'Remove this picture', () => { image = null; file.value = ''; drawDrop(); typed(); })]
      : [icon('upload'), h('span', { class: 'grow' }, 'Drop or paste a picture here, or type its web address above.'), button('Choose a picture', () => file.click())]));
  }
  async function take(f) {
    if (!f) return;
    error.textContent = '';
    if (f.size > 25 * 1024 * 1024) return void (error.textContent = 'Pictures can be up to 25 MB.');
    try {
      image = { name: f.name || 'Pasted picture', data: await readFile(f) };
    } catch (err) {
      return void (error.textContent = err.message);
    }
    picks.querySelector('[value=image]').checked = true;
    choose('image');
  }
  const form = h('form', { class: 'search', onsubmit: (e) => {
    e.preventDefault();
    run();
  } });
  form.addEventListener('dragover', (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    form.classList.add('over');
  });
  form.addEventListener('dragleave', () => form.classList.remove('over'));
  form.addEventListener('drop', (e) => {
    form.classList.remove('over');
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    take(e.dataTransfer.files[0]);
  });
  box.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) {
      e.preventDefault();
      take(f);
    }
  });
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    form.requestSubmit();
  });

  // ---- what will happen
  function choose(t) {
    draft.type = t;
    box.placeholder = EXAMPLE[t];
    drawDrop();
    typed();
  }
  function fitBox() {
    box.style.height = '';
    if (box.value) box.style.height = `${Math.min(box.scrollHeight, 340)}px`;
  }
  async function typed() {
    draft.text = box.value;
    fitBox();
    const mine = ++ask;
    const lines = linesOf(box.value);
    if (image || draft.type) {
      graphic.light([draft.type]);
      const n = usable(draft.type);
      hint.textContent = lines.length > 1 ? `${count(Math.min(lines.length, MAX))} searches, ${plural(n, 'source')} each.` : `${plural(n, 'source')} will be checked.`;
      return;
    }
    if (!lines.length) {
      graphic.light([]);
      hint.textContent = `For several searches at once, press Shift + Enter for a new line. Up to ${MAX}.`;
      return;
    }
    await new Promise((r) => setTimeout(r, 160));
    if (mine !== ask) return;
    const types = await Promise.all(lines.slice(0, MAX).map((query) => api('/detect', 'POST', { query }).then((r) => r.type, () => null)));
    if (mine !== ask) return;
    graphic.light(types.filter(Boolean));
    const unsure = types.filter((t) => !t).length;
    if (lines.length === 1) hint.textContent = types[0] ? `Looks like ${/^[aeio]/i.test(word(types[0])) ? 'an' : 'a'} ${word(types[0])}. ${plural(usable(types[0]), 'source')} will be checked.` : 'Choose what kind of clue this is.';
    else hint.textContent = `${count(types.length)} searches: ${[...new Set(types.filter(Boolean))].map((t) => plural(types.filter((x) => x === t).length, word(t))).join(', ')}${unsure ? `. ${unsure} not recognised, so choose a kind` : ''}.`;
  }

  async function run() {
    error.replaceChildren();
    const lines = linesOf(box.value);
    if (!lines.length && !image) {
      box.focus();
      return void (error.textContent = 'Enter something to search for.');
    }
    if (lines.length > MAX) return void (error.textContent = `That is ${lines.length} lines. Up to ${MAX} searches can start at once.`);
    if (!lawful.checked) {
      lawful.focus();
      return void (error.textContent = 'Confirm that you have a lawful reason first.');
    }
    const jobs = image ? [{ type: 'image', query: '', image }] : lines.map((query) => ({ type: draft.type || undefined, query }));
    submit.disabled = true;
    const here = location.hash;
    const failed = await go(jobs);
    submit.disabled = false;
    if (failed.length === jobs.length || location.hash === here) {
      error.replaceChildren(...failed.filter((f) => !f.signedOut).map((f) => h('p', {}, jobs.length > 1 ? `${f.job.query}: ${f.message}` : f.message)));
    } else failed.forEach((f) => problem(new Error(`${f.job.query}: ${f.message}`)));
    if (failed.length < jobs.length) {
      image = null;
      draft = { type: draft.type, text: '' };
    }
  }

  add(form, picks, h('div', { class: 'box' }, box, submit), file, drop, hint, error, h('label', { class: 'check' }, lawful, h('span', {}, LAWFUL)), h('details', { class: 'options' }, h('summary', {}, 'Search options'), searchOptions()),
    inPage && h('p', { class: 'muted' }, 'Searches run in your browser and are saved only there. The sources see your IP address, as with any website you visit.'));
  main.replaceChildren(h('div', { class: 'home' },
    h('div', { class: 'lead-in' },
      h('h1', {}, 'Trace a digital footprint'),
      h('p', { class: 'lead' }, 'Enter one clue, and Footprint looks it up in public sources and brings the answers together.'),
      form,
      recent.length > 0 && h('section', { class: 'recent' }, h('h2', {}, 'Recent searches'), h('ul', {}, recent.slice(0, 6).map((r) => h('li', {}, h('a', { href: `#/s/${r.id}` }, icon(TYPE_ICON[r.type], 17), h('span', { class: 'grow' }, r.display), h('span', { class: 'muted' }, r.status === 'running' ? 'Running' : `${r.summary.found} found, ${day(r.created_at)}`))))), recent.length > 6 && h('p', {}, h('a', { href: '#/history' }, 'All searches')))),
    graphic.el));
  box.value = draft.text;
  choose(draft.type);
  if (matchMedia('(hover: hover)').matches) box.focus();
  return null;
}
