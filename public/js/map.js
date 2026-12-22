// Places in a search, on an OpenStreetMap map. Place names are looked up only when this tab is opened.
import { h, icon, out, plural } from './dom.js';
import { placesOf } from './digest.js';
import { api, settings } from './store.js';

let leaflet;
function loadLeaflet() {
  leaflet ||= Promise.all([
    import('../vendor/leaflet/leaflet-src.esm.js'),
    new Promise((ok, fail) => document.head.append(h('link', { rel: 'stylesheet', href: new URL('../vendor/leaflet/leaflet.css', import.meta.url), onload: ok, onerror: fail }))),
  ]).then(([L]) => L);
  return leaflet;
}

const known = new Map(); // place name -> { lat, lng, label, kind } or null when it is not a place

export async function mapView(root, rec) {
  const L = await loadLeaflet();
  const canvas = h('div', { class: 'map', role: 'application', 'aria-label': 'Map of the places found' });
  const status = h('p', { class: 'muted', role: 'status' });
  const list = h('ol', { class: 'places' });
  root.replaceChildren(h('div', { class: 'mapbox' }, canvas, h('div', { class: 'maplist' }, status, list)), h('p', { class: 'muted' }, 'Place names from profiles are sent to OpenStreetMap to find them. People can write any place on a profile, and an IP address only shows a rough area.'));

  const map = L.map(canvas, { worldCopyJump: true, minZoom: canvas.clientWidth > 600 ? 2 : 1, zoomAnimation: !settings.calm, fadeAnimation: !settings.calm, markerZoomAnimation: !settings.calm }).setView([25, 10], 2);
  // OpenStreetMap needs to know which site asks for its tiles, so send the name of this website and nothing more.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'origin', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors' }).addTo(map);
  map.attributionControl.setPrefix(false);
  const pins = L.featureGroup().addTo(map);
  const resize = new ResizeObserver(() => map.invalidateSize());
  resize.observe(canvas);

  let gone = false;
  let busy = false;
  let shown = '';
  const failed = new Set();

  function draw(places) {
    // Put everything that lands on the same spot into one pin.
    const spots = new Map();
    const put = (at, label, from, sure) => {
      const k = `${at.lat.toFixed(2)},${at.lng.toFixed(2)}`;
      if (!spots.has(k)) spots.set(k, { ...at, label, from: [], sure });
      spots.get(k).from.push(...from);
    };
    for (const p of places.exact) put(p, p.label, p.from, true);
    const lost = [];
    for (const p of places.named) {
      const hit = known.get(p.label);
      if (hit) put(hit, p.label, p.from, false);
      else if (known.has(p.label)) lost.push(p);
    }
    const all = [...spots.values()].sort((a, b) => b.from.length - a.from.length);
    const sig = JSON.stringify([all, lost]);
    if (sig === shown) return;
    const fit = all.length !== pins.getLayers().length;
    shown = sig;
    pins.clearLayers();
    list.replaceChildren();
    const who = (f) => h('li', {}, f.url ? out(f.url, f.source) : f.source, f.who && ` ${f.who}`, f.note && h('span', { class: 'muted' }, ` ${f.note}`));
    for (const s of all) {
      const marker = L.marker([s.lat, s.lng], { icon: L.divIcon({ className: 'pin', html: h('span', {}, s.from.length > 1 ? s.from.length : ''), iconSize: [30, 30], iconAnchor: [15, 15] }), title: s.label, alt: `${s.label}, ${plural(s.from.length, 'source')}` });
      marker.bindPopup(h('div', {}, h('strong', {}, s.label), h('ul', {}, s.from.slice(0, 15).map(who))), { maxWidth: 260 });
      pins.addLayer(marker);
      list.append(h('li', {}, h('button', { type: 'button', class: 'place', onclick: () => {
        map.setView([s.lat, s.lng], Math.max(map.getZoom(), s.sure ? 9 : 6));
        marker.openPopup();
      } }, icon('pin', 16), h('span', {}, h('strong', {}, s.label), h('span', { class: 'muted' }, s.from.map((f) => f.source).slice(0, 4).join(', ') + (s.from.length > 4 ? ` and ${s.from.length - 4} more` : ''))))));
    }
    if (lost.length) list.append(h('li', { class: 'muted' }, `Not places on the map: ${lost.map((p) => p.label).join(', ')}`));
    if (fit && all.length) map.fitBounds(pins.getBounds().pad(0.12), { maxZoom: 9, animate: false });
  }

  async function update() {
    const places = placesOf(rec);
    draw(places);
    if (busy || gone) return;
    busy = true;
    for (;;) {
      const todo = placesOf(rec).named.map((p) => p.label).filter((l) => !known.has(l) && !failed.has(l));
      if (!todo.length || gone) break;
      status.textContent = `Looking up ${plural(todo.length, 'place')}…`;
      const batch = todo.slice(0, 3); // OpenStreetMap allows one lookup per second
      const found = await api('/geocode', 'POST', { queries: batch }).catch(() => null);
      for (const q of batch) {
        if (!found || found[q]?.failed || found[q] === undefined) failed.add(q);
        else known.set(q, found[q]);
      }
      if (!gone) draw(placesOf(rec));
    }
    busy = false;
    if (gone) return;
    const n = pins.getLayers().length;
    status.textContent = [n ? plural(n, 'place') : rec.status === 'running' ? 'Places appear here as the sources reply.' : 'No source gave a place for this search.', failed.size && `${plural(failed.size, 'place')} could not be looked up. Open this tab again to retry.`].filter(Boolean).join('. ');
  }
  update();
  return {
    update,
    leave: () => {
      gone = true;
      resize.disconnect();
      map.remove();
    },
  };
}
