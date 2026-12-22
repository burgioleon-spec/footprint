// How to use this Footprint server from other programs.
import { button, copy, fill, h } from './dom.js';
import { table } from './cards.js';
import { meta } from './store.js';

export default async function page({ main, title }) {
  title('Use the API', true);
  const base = location.origin;
  const locked = meta.access_key_required;
  const sample = { type: 'username', query: 'octocat', timeout: 60 };
  const json = JSON.stringify(sample);
  const EXAMPLES = {
    PowerShell: `$body = '${json}'\nInvoke-RestMethod -Method Post -Uri "${base}/api/v2/request" -ContentType "application/json"${locked ? ' -Headers @{ "api-key" = $env:FOOTPRINT_KEY }' : ''} -Body $body`,
    curl: `curl -X POST ${base}/api/v2/request \\\n  -H "Content-Type: application/json" \\\n${locked ? '  -H "api-key: $FOOTPRINT_KEY" \\\n' : ''}  -d '${json}'`,
    Python: `import ${locked ? 'os, ' : ''}requests\n\nr = requests.post(\n    "${base}/api/v2/request",\n    json=${json},\n${locked ? '    headers={"api-key": os.environ["FOOTPRINT_KEY"]},\n' : ''}    timeout=90,\n)\nfor result in r.json():\n    print(result["name"], result["status"])`,
    JavaScript: `const r = await fetch("${base}/api/v2/request", {\n  method: "POST",\n  headers: { "Content-Type": "application/json"${locked ? ', "api-key": process.env.FOOTPRINT_KEY' : ''} },\n  body: JSON.stringify(${json}),\n});\nfor (const result of await r.json()) console.log(result.name, result.status);`,
  };
  const code = h('pre', { tabindex: 0 });
  const picks = h('div', { class: 'segments', role: 'group', 'aria-label': 'Language' });
  let shown = 'PowerShell';
  function draw() {
    code.textContent = EXAMPLES[shown];
    picks.replaceChildren(...Object.keys(EXAMPLES).map((k) => h('button', { type: 'button', 'aria-pressed': String(k === shown), onclick: () => {
      shown = k;
      draw();
      picks.querySelector('[aria-pressed=true]').focus();
    } }, k)));
  }
  const section = (name, ...body) => h('section', { class: 'fact' }, h('h2', {}, name), h('div', { class: 'fact-body' }, body));
  fill(main,
    h('h1', { tabindex: -1 }, 'Use the API'),
    h('p', { class: 'lead' }, 'Your own programs can run the same searches. Requests go to this Footprint server and need no account.'),
    section('Example', picks, h('div', { class: 'code' }, code, button('Copy', () => copy(code.textContent), { icon: 'copy' }))),
    locked && section('Access key', h('p', {}, 'Send your access key in a header named “api-key”. Keep it out of web addresses and shared files.')),
    section('Addresses', table({ columns: ['Address', 'What it does'], rows: [
      ['POST /api/v2/request', 'Runs a search and answers with a list once every source has finished.'],
      ['POST /api/v2/request/stream', 'Sends each result as soon as it arrives, one JSON object per line.'],
      ['GET /api/modules', 'Lists the sources and whether each one is ready.'],
      ['GET /api/searches', 'Lists saved searches. Add /<id> for one of them.'],
    ], caption: 'API addresses' }), h('p', { class: 'muted' }, 'The two search addresses also accept GET, with the same names in the query string.')),
    section('What to send', table({ columns: ['Name', 'Value', 'If left out'], rows: [
      ['type', meta.types.filter((t) => t !== 'image').join(', '), 'Required'],
      ['query', 'What to search for', 'Required'],
      ['timeout', 'Seconds, from 25 to 80', '60'],
      ['exact_match', 'true or false. For names: leave out similar ones.', 'true'],
      ['include_all', 'true also returns sources that found nothing or failed', 'false'],
      ['save', 'true keeps the search in the history', 'false'],
    ], caption: 'Request fields' })),
    section('What comes back', table({ columns: ['Name', 'Meaning'], rows: [
      ['module, name, category', 'Which source this is'],
      ['status', 'found, not_found, error or skipped'],
      ['query, from', 'What was searched, and why'],
      ['reliable_source', 'false when only the existence of a page was checked'],
      ['spec_format', 'The finds with standard names, such as username, location or creation_date. Each has a proper_key, a value and a type.'],
      ['front_schemas', 'The same finds, ready to display'],
      ['data', 'What the source sent, shortened'],
    ], caption: 'Response fields' })),
  );
  draw();
  return null;
}
