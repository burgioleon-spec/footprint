// The picture on the start page: the names of all sources, set in the shape of a shoe print.
// Choosing a kind of search presses down the sources that will be checked, from heel to toe.
import { h } from './dom.js';

// Left and right edge of the print at points from toe (0) to heel (1), as parts of the width.
const OUTLINE = [
  [0, 0.36, 0.66], [0.03, 0.25, 0.76], [0.08, 0.15, 0.86], [0.16, 0.07, 0.94], [0.26, 0.03, 0.98], [0.36, 0.05, 0.98], [0.46, 0.12, 0.94], [0.55, 0.2, 0.88], [0.62, 0.25, 0.83],
  [0.7, 0.25, 0.82], [0.78, 0.21, 0.83], [0.87, 0.2, 0.82], [0.94, 0.24, 0.77], [1, 0.35, 0.66],
];
const WIDTH = 62; // characters across the widest part
const WAIST = 0.655; // the break between sole and heel

function edges(t) {
  const i = Math.max(1, OUTLINE.findIndex(([at]) => at >= t));
  const [a, b] = [OUTLINE[i - 1], OUTLINE[i]];
  const p = (t - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * p, a[2] + (b[2] - a[2]) * p];
}

/** Fill the outline with names; returns null when they do not all fit in this many rows. */
function pack(sources, rows) {
  const pool = [...sources];
  const lines = [];
  for (let r = 0; r < rows; r++) {
    const t = (r + 0.5) / rows;
    const [left, right] = edges(t);
    if (Math.abs(t - WAIST) < 0.5 / rows) {
      lines.push({ left, right, line: [] });
      continue;
    }
    let room = Math.floor((right - left) * WIDTH);
    const line = [];
    while (pool.length) {
      const fits = pool.filter((s) => s.label.length <= room);
      if (!fits.length) break;
      // Take names in order while there is space, then the one that fills the rest of the row best.
      const next = room > 26 ? fits[0] : fits.reduce((a, b) => (b.label.length > a.label.length ? b : a));
      line.push(next);
      pool.splice(pool.indexOf(next), 1);
      room -= next.label.length + 1;
    }
    lines.push({ left, right, line, loose: room > 7 });
  }
  return pool.length ? null : lines;
}

export function sole(modules) {
  const seen = new Set();
  const sources = modules
    .map((m) => ({ ...m, label: m.name.replace(/\s*\(.*\)/, '') }))
    .filter((m) => m.kind !== 'links' && m.label.length < 24 && !seen.has(m.label) && seen.add(m.label))
    .sort((a, b) => ((a.name.length * 7 + a.name.charCodeAt(1) * 31) % 97) - ((b.name.length * 7 + b.name.charCodeAt(1) * 31) % 97));
  let rows = 16;
  let lines = null;
  while (!lines && rows < 90) lines = pack(sources, ++rows);
  const marks = [];
  const el = h('div', { class: 'sole', role: 'img', 'aria-label': `The names of ${sources.length} sources, set in the shape of a shoe print` },
    (lines || []).map(({ left, right, line, loose }, r) => h('div', { class: loose ? 'loose' : '', style: { 'margin-left': `${left * 100}%`, width: `${(right - left) * 100}%`, '--n': rows - r } }, line.map((m) => {
      const span = h('span', { class: m.runnable ? '' : 'off' }, m.label);
      marks.push([span, m]);
      return span;
    }))));
  return {
    el,
    light(types) {
      for (const [span, m] of marks) span.classList.toggle('on', m.runnable && types.some((t) => m.types.includes(t)));
    },
  };
}
