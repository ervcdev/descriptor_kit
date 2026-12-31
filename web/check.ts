// The "Descriptor Check" view: the saved report of docs/, shown as it is. It reads nothing from the network.
import type { Level, Report } from '../src/check.ts';
import { scale } from '../src/core.ts';
import saved from '../docs/descriptor-check.json';
import { el, rows } from './dom.ts';

type Verdict = Report & { hash: string; ledger: number; function: string; contract: string; intent?: string; fields: { label: string; value: string }[] };
type Saved = {
  read: string;
  descriptors: { id: string; title: string }[];
  results: Record<string, Verdict[]>;
  transactions: { events_source: string }[];
  answers: Record<string, unknown>;
};
const report = saved as unknown as Saved;

const WHERE: Record<Level, string> = {
  summary: 'in the summary',
  'authorization tree only': 'not in the summary: only in the authorization tree',
  nowhere: 'nowhere: hidden from a wallet that follows the draft',
};

/** A Stellar asset is named after what its contract answered when the report was read. */
function amount(token: string, value: string) {
  const name = report.answers[`getter ${token} name`];
  if (typeof name !== 'string') return { asset: 'Token', text: `${value} (raw units)` };
  const [code, issuer] = name === 'native' ? ['XLM'] : name.split(':');
  return { asset: issuer ? `${code}, issuer ${issuer}` : code, text: `${scale(BigInt(value), 7)} ${code}` };
}

const host = document.querySelector<HTMLElement>('#check-view')!;
let descriptor = report.descriptors[0].id;
let chosen = 0;

function choice(label: string, pressed: boolean, act: () => void) {
  const button = el('button', '', label);
  button.setAttribute('type', 'button');
  button.setAttribute('aria-pressed', String(pressed));
  button.addEventListener('click', act);
  return button;
}

const selector = el('div', 'examples');
const strip = el('ol', 'strip');
const detail = el('section');
detail.setAttribute('aria-label', 'Verdict');

function verdict(v: Verdict) {
  const good = v.result === 'MATCHES';
  const box = el('div', good ? 'verdict' : 'alarm');
  box.append(el('h2', '', v.result), el('p', '', v.reason));

  const sheet = el('article', 'compare');
  const claim = el('div', 'asked');
  claim.append(el('h2', '', 'What the descriptor’s summary shows'), el('p', 'function', v.intent ?? 'Not described'), rows(v.fields));
  const moved = el('div', 'does');
  moved.append(el('h2', '', 'What left the accounts that authorized'));
  if (!v.left.length) moved.append(el('p', '', 'Nothing left.'));
  for (const out of v.left) {
    const { asset, text } = amount(out.token, out.value);
    moved.append(el('h3', '', text), rows([{ label: 'Asset', value: asset }, { label: 'Token contract', value: out.token }, { label: 'Shown', value: WHERE[out.level] }]));
  }
  sheet.append(claim, moved);

  const facts = rows([
    { label: 'Function', value: `${v.function} on ${v.contract}` },
    { label: 'Transaction', value: v.hash },
    { label: 'Ledger', value: String(v.ledger) },
    { label: 'Events read from', value: report.transactions[chosen].events_source },
  ]);
  return [box, sheet, facts];
}

function render() {
  const results = report.results[descriptor];
  selector.replaceChildren(
    el('span', '', 'Descriptor'),
    ...report.descriptors.map((d) => choice(d.title, d.id === descriptor, () => ((descriptor = d.id), render(), focus(selector)))),
  );
  strip.replaceChildren(
    ...results.map((v, i) => {
      const item = el('li');
      const button = choice('', i === chosen, () => ((chosen = i), render(), focus(strip)));
      button.className = v.result === 'MATCHES' ? '' : 'flagged';
      button.append(el('span', 'hash', `${v.hash.slice(0, 8)}…`), el('span', 'result', v.result));
      item.append(button);
      return item;
    }),
  );
  detail.replaceChildren(...verdict(results[chosen]));
}

/** The buttons are made again on every choice, so the keyboard is put back on the chosen one. */
function focus(group: Element) {
  group.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
}

/** Called by the page: an import with no name would be dropped from the build (`sideEffects` in package.json). */
export function showCheck() {
  host.append(
    el('p', 'headline', 'A descriptor is a claim. Here it is checked against what really moved.'),
    el(
      'p',
      'meta',
      `${report.transactions.length} Mainnet transactions, all made by others, read on ${report.read.slice(0, 10)} (UTC). This view shows that saved report and reads nothing from the network.`,
    ),
    selector,
    el('p', 'meta', '“Altered by us for the demo” is our copy of the original without its “You pay” field. It is not a real descriptor.'),
    strip,
    detail,
    el('p', 'meta', 'Amounts only: labels are not read, what arrives is not checked, and a payment without an event is not seen.'),
  );
  render();
}
