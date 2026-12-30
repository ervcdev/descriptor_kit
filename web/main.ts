import './style.css';
import type { Display } from '../src/core.ts';
import { parseDescriptor } from '../src/load.ts';
import { explain, NETWORKS, type Explanation, type NetworkName } from '../src/network.ts';
import type { AuthNode, AuthView } from '../src/transaction.ts';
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
  for (const line of lines) {
    const value = el('dd', '', line.value);
    // A long structure scrolls in place, so it does not push the explanation off the screen. Nothing is cut.
    if (line.value.length > 200) {
      value.className = 'long';
      value.tabIndex = 0;
    }
    list.append(el('dt', '', line.label), value);
  }
  return list;
}

/** The pasted input, shown as it is: long, and unreadable on purpose. */
type Source = { title: string; text: string };

function blob({ title, text }: Source) {
  const box = el('div', 'xdr');
  const data = el('pre', 'blob clipped', text);
  box.append(el('h2', '', title), data);
  if (text.length > 120) {
    const toggle = el('button', '', 'Show all of it');
    toggle.setAttribute('type', 'button');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      const clipped = data.classList.toggle('clipped');
      toggle.textContent = clipped ? 'Show all of it' : 'Show less';
      toggle.setAttribute('aria-expanded', String(!clipped));
    });
    box.append(toggle);
  }
  return box;
}

/** How the two columns are titled: something already sent is not something to sign. */
type Titles = { asked: string; does: string };

function titles(outcome: Explanation['outcome']): Titles {
  if (outcome === 'failed') return { asked: 'What was sent', does: 'What it would have done' };
  if (outcome === 'succeeded') return { asked: 'What was sent', does: 'What it actually did' };
  return { asked: 'What you’re asked to sign', does: 'What it actually does' };
}

/** One call: the raw function and arguments on one side, the description on the other. */
function compare(display: Display, heading: Titles, source?: Source) {
  const box = el('article', 'compare');

  const asked = el('div', 'asked');
  asked.append(el('h2', '', heading.asked), el('p', 'function', display.function), rows(display.raw));
  if (display.contract) asked.append(el('p', 'meta', `on contract ${display.contract}`));

  const does = el('div', display.described ? 'does' : 'does unknown');
  if (display.described) {
    does.append(el('h2', '', heading.does), el('h3', '', display.intent), rows(display.fields));
    if (display.asset) does.append(el('p', 'meta', `Asset: ${display.asset}`));
    for (const { contract } of display.token_claims ?? []) does.append(el('p', 'meta', `Unverified token contract: ${contract}`));
    if (display.omitted) does.append(el('p', 'meta', `${display.omitted} argument(s) only visible in the raw data`));
  } else {
    does.append(el('h2', '', 'We can’t describe this call'), el('p', '', `Reason: ${display.not_described}`), rows(display.raw));
  }

  box.append(asked, does);
  if (source) box.append(blob(source));
  return box;
}

/** `shown` is the display of the very same call, already on screen: it is not repeated. */
function tree(node: AuthNode, heading: Titles, shown?: Display, source?: Source): HTMLElement {
  const box = el('div');
  if (JSON.stringify(node.display) !== JSON.stringify(shown)) box.append(compare(node.display, heading, source));
  else box.append(el('p', 'meta', 'It covers the call shown above.'));
  for (const child of node.sub_invocations ?? []) {
    const nested = el('div', 'nested');
    nested.append(el('p', 'meta', '↳ which also authorizes'), tree(child, heading));
    box.append(nested);
  }
  return box;
}

/** §5.2: who authorizes, until when, and whether the signature is tied to that address. */
function authorization(entry: AuthView, heading: Titles, shown?: Display, source?: Source) {
  const { address, kind, signature_expiration_ledger: until } = entry.credentials;
  const box = el('div', 'facts');
  const who = address ?? 'no address';
  box.append(el('p', '', `Authorization from ${who}${kind === 'source_account' ? ' (source account of the operation)' : ''}`));
  if (until !== undefined) box.append(el('p', '', `Signature valid until ledger ${until}`));
  box.append(tree(entry.tree, heading, entry.same_call ? shown : undefined, source));
  return box;
}

/** Every warning of the explanation in one place, at the top. None is folded or left out. */
function alarm({ warnings, operations, authorization }: Explanation) {
  const entries = [...operations.flatMap((op) => op.auth ?? []), ...(authorization ? [authorization] : [])];
  const all = [
    ...warnings,
    ...entries.flatMap(({ credentials: { note, delegates } }) => [
      ...(delegates ? [`These delegates sign on behalf of that address: ${delegates.join(', ')}`] : []),
      ...(note ? [`Careful: ${note}.`] : []),
    ]),
  ];
  if (!all.length) return undefined;
  const box = el('div', 'alarm');
  box.setAttribute('role', 'alert');
  const list = el('ul');
  for (const text of new Set(all)) list.append(el('li', '', text));
  box.append(el('h2', '', all.length > 1 ? 'Warnings' : 'Warning'), list);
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
  const box = el('div', 'facts');
  box.append(el('h2', '', 'The rest of the transaction'));
  const lines = summary.others.map((value, i) => ({ label: `Other operation ${i + 1}`, value }));
  lines.push({ label: 'Transaction from', value: summary.source });
  if (summary.fee_payer) lines.push({ label: 'Fee paid by', value: summary.fee_payer });
  lines.push({ label: 'Maximum fee', value: summary.max_fee });
  if (summary.memo) lines.push({ label: 'Memo', value: summary.memo });
  box.append(rows(lines));
  return box;
}

function render(explanation: Explanation, net: NetworkName, text: string, example?: Example) {
  const [className, message] = status(explanation, net, example !== undefined);
  say(className, example ? `${message} ${example.note}.` : message);
  const heading = titles(explanation.outcome);
  const source = { title: /^[0-9a-f]{64}$/i.test(text) ? 'Transaction hash' : 'The XDR, as a wallet receives it', text };
  const warning = alarm(explanation);
  result.replaceChildren(...(warning ? [warning] : []));
  if (explanation.authorization) result.append(authorization(explanation.authorization, heading, undefined, source));
  explanation.operations.forEach((op, i) => {
    result.append(compare(op.invocation, heading, i === 0 ? source : undefined));
    for (const entry of op.auth ?? []) result.append(authorization(entry, heading, op.invocation));
  });
  if (explanation.summary) result.append(around(explanation.summary));
  if (explanation.problems.length) {
    result.append(el('p', 'meta', `Could not read from the network: ${explanation.problems.join(' | ')}`));
  }
}

let loaded: Example | undefined;
let latest = 0;

async function run() {
  const turn = ++latest;
  const net = network.value as NetworkName;
  const text = input.value.trim();
  say('status', 'Reading…');
  result.replaceChildren();
  // An untouched example uses its saved ledger data; anything else reads the live network.
  const example = loaded && loaded.xdr === text && loaded.network === net ? loaded : undefined;
  try {
    const explanation = await explain(input.value, net, { descriptors, reader: example && savedReader(example.ledger) });
    if (turn === latest) render(explanation, net, text, example);
  } catch (error) {
    if (turn === latest) say('warning error', (error as Error).message);
  }
}

/** An explanation never stays on screen next to a different input. */
function clear() {
  latest += 1;
  say('', '');
  result.replaceChildren();
  press();
}
input.addEventListener('input', clear);
network.addEventListener('change', clear);

/** Marks the example on screen; none once the input or the network is someone's own. */
function press(active?: Element) {
  for (const button of document.querySelectorAll('#examples button')) button.setAttribute('aria-pressed', String(button === active));
}

$('#form').addEventListener('submit', (event) => {
  event.preventDefault();
  // The answer appears above the form.
  void run().then(() => state.scrollIntoView());
});

$('#own').addEventListener('click', () => {
  input.focus();
  input.select();
});

function show(example: Example, button: Element) {
  loaded = example;
  input.value = example.xdr;
  network.value = example.network;
  press(button);
  void run();
}

for (const example of examples) {
  const button = el('button', '', example.title);
  button.setAttribute('type', 'button');
  button.addEventListener('click', () => show(example, button));
  $('#examples').append(button);
  // Something to see without touching anything.
  if (example.id === 'fake') show(example, button);
}
