// Reads transactions once and writes the report of docs/: npm run report
// `npm run verify` computes the verdicts again from what is saved here, without the network.
import fs from 'node:fs';
import net from 'node:net';
import { parseDescriptor } from '../src/load.ts';
import { explain, rpcReader } from '../src/network.ts';
import { transactionEvents } from './events.ts';
import { judge, recording, type Answers, type SavedTransaction } from './replay.ts';

net.setDefaultAutoSelectFamilyAttemptTimeout(3_000);

/** All made by others. Found by asking a public node which recent transactions call this contract. */
const HASHES = [
  '02c785c9a74a500a78025552cf44766a58885236aba2396a456d9651c3e08a44',
  'def98dd6ddbe3bb5cfa4de74e8e2835854345d521f1c3566e767d7057c2cc25d',
  'aa77012d46996709ebae21d9e708d637542e00fb614ec12ff426cd203a7f198f',
  '87904f8fc7aabaaf891f8dfd5e8d4cff895e16b677eb4fc32b571b9e53566aa3',
  'a8b0875fb8c4091b086e16194d16cc03f628a423be0730a0564b171852fb95ef',
  '38486792b25bc4fd7be5c2eb5641e91d71b312d4673b460ba50f9123051646a2',
  'bfab21b4beeac28ac0c9eb38c5fc1e95b2358690af38c6b5eabf20e0b95ac54d',
];
const DESCRIPTORS = [
  { id: 'original', file: 'descriptors/aquarius-front.json', title: 'Original' },
  { id: 'altered', file: 'descriptors/altered/aquarius-front-hides-payment.json', title: 'Altered by us for the demo' },
];
const ROUTER = 'CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK';
const network = 'mainnet';
const descriptors = DESCRIPTORS.map((d) => parseDescriptor(fs.readFileSync(d.file, 'utf8')));
const reader = rpcReader(network);
const answers: Answers = {};
const transactions: SavedTransaction[] = [];

for (const hash of HASHES) {
  const found = await reader.transaction(hash);
  if (!found) throw new Error(`${hash} is not on ${network}`);
  const { events, source } = await transactionEvents(hash, found.ledger, network);
  const transaction: SavedTransaction = {
    hash,
    ledger: found.ledger,
    successful: found.successful === true,
    envelope: found.envelope,
    events_source: source,
    events: events.filter((e) => ['transfer', 'burn', 'clawback', 'mint', 'approve'].includes(e.body.v0.topics[0]?.symbol)),
  };
  for (const descriptor of descriptors) {
    const explanation = await explain(hash, network, { descriptors: [descriptor], reader: { ...recording(reader, answers), transaction: async () => found } });
    if (explanation.problems.length) throw new Error(`${hash}: ${explanation.problems.join(' | ')}`);
  }
  transactions.push(transaction);
  console.log(hash, source);
}

const results: Record<string, unknown> = {};
for (const [i, d] of DESCRIPTORS.entries()) {
  results[d.id] = await Promise.all(transactions.map((t) => judge(t, answers, descriptors[i], network)));
}

// The other descriptor of the demo: what its contract runs today.
const written = JSON.parse(fs.readFileSync('descriptors/aquarius-router.json', 'utf8')).wasm_hashes;
const now = await reader.executable(ROUTER);
const router = { file: 'descriptors/aquarius-router.json', contract: ROUTER, written_for: written, runs_now: (now.executable as { wasm: string }).wasm, changed_in_ledger: now.modified, transactions: 0 };

const report = { read: new Date().toISOString(), network, descriptors: DESCRIPTORS, results, router, transactions, answers };
fs.writeFileSync('docs/descriptor-check.json', `${JSON.stringify(report)}\n`);

const rows = DESCRIPTORS.flatMap((d) =>
  (results[d.id] as Awaited<ReturnType<typeof judge>>[]).map(
    (v) => `| ${d.title} | \`${v.hash}\` | ${v.ledger} | ${v.result} | ${v.left.map((l) => l.level).join(', ') || 'nothing left'} |`,
  ),
);
fs.writeFileSync(
  'docs/descriptor-check.md',
  `# Descriptor check: Aquarius on Mainnet

Read on ${report.read.slice(0, 10)} (UTC) from ${network}. **All these transactions were made by others.** None is our activity.
Written by \`npm run report\`; \`npm run verify\` computes it again from [descriptor-check.json](descriptor-check.json).
The level says where a wallet following the draft shows each payment that left.

| Descriptor | Transaction | Ledger | Verdict | Level |
| --- | --- | --- | --- | --- |
${rows.join('\n')}

"Altered by us for the demo" is our copy of the original without its "You pay" field.

## The second descriptor: aquarius-router (\`swap\`)

No transaction is judged. Its contract \`${ROUTER}\` changed its code in ledger ${router.changed_in_ledger}:
it now runs \`${router.runs_now}\`, and the descriptor was written for \`${written.join(', ')}\`.
So it describes no new call. A search of 21,000 recent transactions found no direct \`swap\` call to that contract.

Both descriptors are by [KHADEVS](https://github.com/KHADEVS/soroban-clear-sign-cases) (MIT), not by us.

## What is not checked

Amounts only, not labels. Only what leaves, not what arrives. A payment without an event is not seen.
The saved events are as a node or the public ledger archive sent them.
`,
);
console.log('written docs/descriptor-check.json and .md');
