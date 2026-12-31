// Is what a descriptor shows what really left the accounts? Read only, over transactions that already ran.
// Usage: npm run check -- <descriptor.json> --network mainnet <hash> [<hash> ...]
import fs from 'node:fs';
import net from 'node:net';
import { check, type Result } from '../src/check.ts';
import { parseDescriptor } from '../src/load.ts';
import { explain, NETWORKS, type NetworkName } from '../src/network.ts';
import type { Amount } from '../src/core.ts';
import { transactionEvents } from './events.ts';

// Node gives each address of a host 500 ms to connect before giving up on it, too short for some networks.
net.setDefaultAutoSelectFamilyAttemptTimeout(3_000);

const args = process.argv.slice(2);
const at = args.indexOf('--network');
const network = args[at + 1] as NetworkName;
const [file, ...hashes] = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
if (at < 0 || !(network in NETWORKS) || !file || !hashes.length || !hashes.every((h) => /^[0-9a-f]{64}$/i.test(h))) {
  console.error('usage: npm run check -- <descriptor.json> --network testnet|mainnet <hash> [<hash> ...]');
  process.exit(2);
}
const source = fs.readFileSync(file, 'utf8');
const descriptor = parseDescriptor(source);
const { note } = JSON.parse(source);
console.log(`Descriptor ${file} on ${network}${note ? `\n!! ${note}` : ''}`);

const list = (amounts: (Amount & { level?: string })[]) => amounts.map((a) => `\n      ${a.value} of ${a.token}${a.level ? ` [${a.level}]` : ''}`).join('') || ' nothing';
const count: Partial<Record<Result, number>> = {};

for (const hash of hashes.map((h) => h.toLowerCase())) {
  console.log(`\n${hash}`);
  try {
    const explanation = await explain(hash, network, { descriptors: [descriptor] });
    let found, lost: string | undefined;
    try {
      found = await transactionEvents(hash, explanation.ledger!, network);
    } catch (error) {
      lost = (error as Error).message;
    }
    const report = check(explanation, found?.events, NETWORKS[network].passphrase);
    const call = explanation.operations[0].invocation;
    count[report.result] = (count[report.result] ?? 0) + 1;
    console.log(`  call:   ${call.function} on ${call.contract}${call.described ? ` (“${call.intent}”)` : ''}`);
    console.log(`  events: ${found ? `${found.events.length} from the ${found.source}, ledger ${explanation.ledger}` : lost}`);
    console.log(`  shown:${list(report.shown)}`);
    console.log(`  left the accounts that authorized:${list(report.left)}`);
    console.log(`  RESULT: ${report.result} (${report.reason})`);
    for (const problem of explanation.problems) console.log(`  could not read: ${problem}`);
  } catch (error) {
    count.UNCLEAR = (count.UNCLEAR ?? 0) + 1;
    console.log(`  RESULT: UNCLEAR (${(error as Error).message})`);
  }
}
console.log(`\n${hashes.length} read: ${Object.entries(count).map(([result, n]) => `${n} ${result}`).join(', ')}`);
process.exitCode = count.MATCHES === hashes.length ? 0 : 1;
