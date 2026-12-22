// Ways to keep a copy of a search: JSON, CSV and a printed report.
import { download, h, when } from './dom.js';
import { card } from './cards.js';
import { digest } from './digest.js';
import { drawSummary } from './summary.js';

export const STATUS = { found: 'Found', not_found: 'Nothing found', error: 'Failed', skipped: 'Not checked' };
const fileName = (rec) => `footprint-${rec.type}-${String(rec.query || rec.display).replace(/[^\p{L}\p{N}.@+-]+/gu, '_').slice(0, 60)}-${rec.created_at.slice(0, 10)}`;

export function saveJson(rec) {
  const { exported, ...clean } = rec;
  download(`${fileName(rec)}.json`, 'application/json', JSON.stringify(clean, null, 2));
  rec.exported = true;
}

/** Spreadsheet programs run cells that start with these characters as formulas, so mark them as text. */
const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=@\t\r]|^[+-](?![\d\s().-]+$)/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function csvOf(rec) {
  const columns = ['Name', 'Username', 'Email', 'Phone', 'Location', 'Website', 'Created', 'Last seen'];
  const head = ['Source', 'Category', 'Result', 'Searched', 'Title', ...columns, 'Address', 'About', 'Other details', 'Needs checking', 'Problem'];
  const rows = rec.results.flatMap((r) => (r.front_schemas.length ? r.front_schemas : [{ body: {} }]).map((f) => [
    r.name, r.category, STATUS[r.status], r.query, f.title, ...columns.map((c) => f.body[c]), f.profile_url, f.bio,
    Object.entries(f.body).filter(([k]) => !columns.includes(k)).map(([k, v]) => `${k}: ${v}`).join('; '), r.status === 'found' && !r.reliable_source ? 'Yes' : '', r.error,
  ]));
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
export function saveCsv(rec) {
  download(`${fileName(rec)}.csv`, 'text/csv', `\ufeff${csvOf(rec)}`); // the mark makes Excel read it as UTF-8
  rec.exported = true;
}

/** Print the whole search, or save it as a PDF from the print window. */
export async function printReport(rec) {
  const top = h('div', { class: 'view' });
  drawSummary(top, rec, digest(rec));
  const cards = rec.results.filter((r) => r.status === 'found' && r.kind !== 'links').flatMap((r) => r.front_schemas.map((f) => card(rec, r, f)));
  const sheet = h('div', { class: 'report' }, h('h1', {}, rec.display), h('p', {}, `${rec.type_label} search with Footprint, ${when(rec.created_at)}. ${rec.summary.found} of ${rec.total} sources found something.`), top, cards.length > 0 && h('h2', {}, 'All results'), h('div', { class: 'grid' }, cards));
  for (const b of sheet.querySelectorAll('button.textlink')) b.click(); // paper has no "Show more"
  document.body.append(sheet);
  document.body.classList.add('printing');
  const pictures = [...sheet.querySelectorAll('img')];
  for (const p of pictures) p.loading = 'eager';
  // Give the pictures a moment, or they are missing on paper.
  await Promise.race([Promise.allSettled(pictures.map((p) => p.decode())), new Promise((r) => setTimeout(r, 4000))]);
  addEventListener('afterprint', () => {
    sheet.remove();
    document.body.classList.remove('printing');
  }, { once: true });
  print();
  rec.exported = true;
}
