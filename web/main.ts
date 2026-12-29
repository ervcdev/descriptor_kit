import './style.css';
import type { Display } from '../src/core.ts';
import { parseDescriptor } from '../src/load.ts';
import { explain, NETWORKS, type Explanation, type NetworkName } from '../src/network.ts';
import type { AuthNode, AuthView } from '../src/transaction.ts';
import { warnings } from '../src/warnings.ts';
import front from '../descriptors/aquarius-front.json?raw';
import router from '../descriptors/aquarius-router.json?raw';
import saved from './examples.json';
import { savedReader, type Example } from './saved.ts';

const descriptors = [front, router].map(parseDescriptor);
const examples = saved as unknown as Example[];

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const input = $<HTMLTextAreaElement>('#input');
const network = $<HTMLSelectElement>('#network');
const result = $('#result');
const state = $('#status');

/** Everything from the chain is shown as text, never as HTML. */
function el(tag: string, className = '', text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function rows(lines: { label: string; value: string }[]) {
  const list = el('dl');
  for (const line of lines) list.append(el('dt', '', line.label), el('dd', '', line.value));
  return list;
}

function card(display: Display, net: NetworkName) {
  const box = el('article', display.described ? 'card' : 'card undescribed');
  for (const warning of warnings(display, NETWORKS[net].passphrase)) box.append(el('p', 'warning', warning));

  box.append(el('h2', '', display.described ? display.intent : 'Not described — check the raw data'));
  box.append(el('p', 'meta', display.contract ? `${display.function}() on ${display.contract}` : display.function));
  if (display.described) {
    if (display.asset) box.append(el('p', 'meta', `Asset: ${display.asset}`));
    box.append(rows(display.fields));
    for (const { contract } of display.token_claims ?? []) box.append(el('p', 'meta', `Unverified token contract: ${contract}`));
    if (display.omitted) box.append(el('p', 'meta', `${display.omitted} argument(s) only visible in the raw data`));
    const details = el('details');
    details.append(el('summary', '', 'Raw data'), rows(display.raw));
    box.append(details);
  } else {
    box.append(el('p', '', `Reason: ${display.not_described}`), rows(display.raw));
  }
  return box;
}

/** `shown` is the display of the very same call, already on screen: it is not repeated. */
function tree(node: AuthNode, net: NetworkName, shown?: Display): HTMLElement {
  const box = el('div');
  if (JSON.stringify(node.display) !== JSON.stringify(shown)) box.append(card(node.display, net));
  else box.append(el('p', 'meta', 'The call shown above.'));
  for (const child of node.sub_invocations ?? []) {
    const nested = el('div', 'nested');
    nested.append(el('p', 'meta', '↳ which also authorizes'), tree(child, net));
    box.append(nested);
  }
  return box;
}

/** §5.2: who authorizes, until when, and whether the signature is tied to that address. */
function authorization(entry: AuthView, net: NetworkName, shown?: Display) {
  const { address, kind, signature_expiration_ledger: until, note, delegates } = entry.credentials;
  const box = el('div');
  const who = address ?? 'no address';
  box.append(el('p', 'meta', `Authorization from ${who}${kind === 'source_account' ? ' (source account of the operation)' : ''}`));
  if (until !== undefined) box.append(el('p', 'meta', `Signature valid until ledger ${until}`));
  if (delegates) box.append(el('p', 'warning', `These delegates sign on behalf of that address: ${delegates.join(', ')}`));
  if (note) box.append(el('p', 'warning', `Careful: ${note}.`));
  box.append(tree(entry.tree, net, entry.same_call ? shown : undefined));
  return box;
}

function status({ authorization, outcome, ledger, signatures }: Explanation, net: NetworkName, example: boolean): [string, string] {
  if (authorization) {
    return ['status', 'You are asked to sign one authorization, not a whole transaction. If the address below is not yours, you would be signing on its behalf.'];
  }
  if (example) return ['status', 'Saved example, shown as if you were about to sign it.'];
  if (outcome === 'failed') return ['warning', `This transaction FAILED on ${net} (ledger ${ledger}). What it describes did not happen.`];
  if (outcome === 'succeeded') return ['status', `This transaction already ran on ${net} (ledger ${ledger}).`];
  if (outcome === 'ran') return ['warning', `This transaction is in ledger ${ledger} of ${net}, but its result is unknown.`];
  const signed = signatures ? ` It carries ${signatures} signature(s), not checked: yours may still be needed.` : '';
  if (outcome === 'unknown') return ['warning', `Could not check whether this already ran on ${net}. Read it before you sign.${signed}`];
  return ['status', `Not found on ${net}: it was not sent there, or it is too old for this node. Read it before you sign.${signed}`];
}

/** One short line for everyone, also read aloud. The addresses below it are not. */
function say(className: string, text: string) {
  state.className = className;
  state.textContent = text;
  input.setAttribute('aria-invalid', String(className === 'warning error'));
}

/** Fees, payer, memo and any other operation: outside the draft, but part of what is signed. */
function around(summary: NonNullable<Explanation['summary']>) {
  const box = el('div');
  if (summary.others.length) {
    box.append(el('p', 'warning', 'This transaction has other operations besides the contract call. Do not sign it unless you understand all of them.'));
    box.append(rows(summary.others.map((value, i) => ({ label: `operation ${i + 1}`, value }))));
  }
  const lines = [{ label: 'Transaction from', value: summary.source }];
  if (summary.fee_payer) lines.push({ label: 'Fee paid by', value: summary.fee_payer });
  lines.push({ label: 'Maximum fee', value: summary.max_fee });
  if (summary.memo) lines.push({ label: 'Memo', value: summary.memo });
  box.append(rows(lines));
  return box;
}

function render(explanation: Explanation, net: NetworkName, example?: Example) {
  say(...status(explanation, net, example !== undefined));
  result.replaceChildren(...(example ? [el('p', 'meta', example.note)] : []));
  if (explanation.summary) result.append(around(explanation.summary));
  if (explanation.authorization) result.append(authorization(explanation.authorization, net));
  for (const op of explanation.operations) {
    result.append(card(op.invocation, net));
    for (const entry of op.auth ?? []) result.append(authorization(entry, net, op.invocation));
  }
  if (explanation.problems.length) {
    result.append(el('p', 'meta', `Could not read from the network: ${explanation.problems.join(' | ')}`));
  }
}

let loaded: Example | undefined;
let latest = 0;

async function run() {
  const turn = ++latest;
  const net = network.value as NetworkName;
  say('status', 'Reading…');
  result.replaceChildren();
  // An untouched example uses its saved ledger data; anything else reads the live network.
  const example = loaded && loaded.xdr === input.value.trim() && loaded.network === net ? loaded : undefined;
  try {
    const explanation = await explain(input.value, net, { descriptors, reader: example && savedReader(example.ledger) });
    if (turn === latest) render(explanation, net, example);
  } catch (error) {
    if (turn === latest) say('warning error', (error as Error).message);
  }
}

/** An explanation never stays on screen next to a different input. */
function clear() {
  latest += 1;
  say('', '');
  result.replaceChildren();
}
input.addEventListener('input', clear);
network.addEventListener('change', clear);

$('#form').addEventListener('submit', (event) => {
  event.preventDefault();
  void run();
});

for (const example of examples) {
  const button = el('button', '', example.title);
  button.setAttribute('type', 'button');
  button.addEventListener('click', () => {
    loaded = example;
    input.value = example.xdr;
    network.value = example.network;
    void run();
  });
  $('#examples').append(button);
}
