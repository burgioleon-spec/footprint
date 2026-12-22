// Settings. They are kept in this browser. The list of switched-off sources is kept with the searches.
import { button, confirmDelete, count, dialog, fill, h, out, plural, toast } from './dom.js';
import { problem } from './actions.js';
import { api, changeSettings, inPage, meta, removeAllSearches, resetSettings, settings } from './store.js';

const change = (key, inSearch) => (value) => changeSettings(inSearch ? { search: { [key]: value } } : { [key]: value });

function tick(label, about, key, inSearch) {
  const set = change(key, inSearch);
  const box = h('input', { type: 'checkbox', checked: inSearch ? settings.search[key] : settings[key], onchange: () => set(box.checked) });
  return h('label', { class: 'check' }, box, h('span', {}, label, about && h('span', { class: 'muted' }, about)));
}
function choice(label, about, options, key, inSearch) {
  const set = change(key, inSearch);
  const now = String(inSearch ? settings.search[key] : settings[key]);
  const pick = h('select', { onchange: () => set(typeof options[0][0] === 'number' ? Number(pick.value) : pick.value) }, options.map(([v, text]) => h('option', { value: v, selected: String(v) === now }, text)));
  return h('label', { class: 'field' }, h('span', {}, label), pick, about && h('span', { class: 'muted' }, about));
}

function countries() {
  const names = new Intl.DisplayNames(undefined, { type: 'region' });
  return Object.entries(meta.countries).map(([code, calling]) => [code, `${names.of(code) || code} (+${calling})`]).sort((a, b) => a[1].localeCompare(b[1]));
}

/** The options that change what a search does. Also shown under the search box. */
export function searchOptions() {
  return h('div', { class: 'choices' },
    tick('Run follow-up searches', 'For example, look up the domain of an email address.', 'crossSearch', true),
    tick('Look up the IP address of a domain', null, 'domainIp', true),
    tick('Exact names only', 'Leaves out people whose name is only similar.', 'exactName', true),
    tick('Also try the start of an email as a username', 'Finds more, with more false matches.', 'emailLocalPart', true),
    tick('Save finished searches', 'Off: a search is gone once you close it, unless you export it.', 'save', true),
    choice('Time limit for one search', null, [25, 40, 60, 80].map((n) => [n, `${n} seconds`]), 'timeout', true),
    choice('Country for phone numbers without a + code', null, countries(), 'defaultCountry', true));
}

export default async function page({ main, title }) {
  title('Settings', true);
  const section = (name, ...body) => h('section', { class: 'fact' }, h('h2', {}, name), h('div', { class: 'fact-body' }, body));
  const act = (label, run, done) => button(label, () => run().then((r) => r !== false && toast(typeof done === 'function' ? done(r) : done), problem));
  fill(main,
    h('h1', { tabindex: -1 }, 'Settings'),
    h('p', { class: 'lead' }, 'Changes are saved at once, in this browser.'),
    section('Searching', searchOptions()),
    section('Display', h('div', { class: 'choices' },
      choice('Colours', null, [['system', 'Same as this device'], ['light', 'Light'], ['dark', 'Dark']], 'theme'),
      tick('Load pictures from other sites', 'Those sites can see that your connection asked for the picture.', 'pictures'),
      tick('Lighter pages', 'No pictures or movement. Helps on a slow computer.', 'calm'),
      tick('Show the timeline tab', null, 'timeline'),
      tick('Show the map tab', null, 'map'))),
    section('Privacy', h('div', { class: 'choices' },
      tick('Hide what I searched for from the browser tab title', null, 'maskTitle'),
      !inPage && tick('Open each search in a new browser tab', null, 'newTab'),
      tick('Warn me before I lose a search that is not saved', null, 'warnUnsaved'))),
    section('Stored data', h('p', { class: 'muted' }, inPage ? 'Searches, pictures and the board are stored in this browser, on this device only. They go when you clear the browser’s data for this website.' : 'Searches, uploaded pictures and the board are stored in the data folder of the computer that runs Footprint.'), h('div', { class: 'row' },
      act('Forget cached answers', () => api('/cache/clear', 'POST'), (r) => (r.cleared ? `Forgot ${plural(r.cleared, 'cached answer')}` : 'Nothing was cached')),
      act('Delete all searches', async () => (await confirmDelete('Delete all searches?', 'This removes every saved search and uploaded picture. The board stays. This cannot be undone.', 'Delete all')) && removeAllSearches().then(() => true), 'All searches deleted'),
      button('Reset settings', async () => {
        if (!(await dialog({ title: 'Reset all settings?', body: h('p', {}, 'Every setting on this page goes back to how it started.'), actions: [{ label: 'Keep mine', value: '' }, { label: 'Reset', value: 'yes', kind: 'main' }] }))) return;
        resetSettings();
        page({ main, title });
        toast('Settings reset');
      }))),
    meta.access_key_required && section('This device', h('p', { class: 'muted' }, 'You are signed in with the access key.'), button('Sign out', () => api('/session', 'DELETE').then(() => dispatchEvent(new Event('signedout')), problem), { icon: 'signout' })),
    section('About', h('p', {}, `Footprint ${meta.version}, with ${count(meta.total_modules)} sources. `, h('a', { href: '#/sources' }, 'See the sources'), ' or ', inPage ? out(meta.code, 'get the full version') : h('a', { href: '#/api' }, 'use it from your own programs'), '.')),
  );
  return null;
}
