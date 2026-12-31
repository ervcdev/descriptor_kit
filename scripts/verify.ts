// Checks our own evidence: npm run verify
// 1. Reads our four Testnet transactions from the live network and compares what the library says of each.
// 2. Computes the saved descriptor report again from what it holds, without the network.
import fs from 'node:fs';
import net from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { parseDescriptor } from '../src/load.ts';
import { explain } from '../src/network.ts';
import { judge } from './replay.ts';

net.setDefaultAutoSelectFamilyAttemptTimeout(3_000);
let failed = 0;
const line = (ok: boolean, text: string) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

/** Sent by us with `npm run demo`, see docs/testnet.md. */
const OURS = [
  { hash: '8d302a8604505936d272add469f863b22214d1da5663431f0f495f1904927fc8', says: ['Send tokens', '1 XLM'] },
  { hash: '5b23f29d73fa0ea98207c52c20922452d9c4eafd04881d41fa35646eda72516a', says: ['Approve token spending', '1000 XLM'] },
  { hash: 'd312f21eb62703aa9521c1dce71bd8c2080df33e23cb791ea30c55a309034859', says: ['Send tokens', '100 USDC', 'NOT issued by Circle'] },
  { hash: '5bf6c2b207dccd1d98bc831c51a0c1ab20fe65ecea2c71c5a354ce3ef6961787', says: ['Send tokens', '0.1 XLM', '"W'] },
];
console.log('Our Testnet transactions, read from the network:');
for (const { hash, says } of OURS) {
  try {
    const { outcome, operations, warnings } = await explain(hash, 'testnet');
    const call = operations[0].invocation;
    const said = JSON.stringify([call.described && call.intent, call.described && call.fields.map((f) => f.value), warnings]);
    const missing = says.filter((word) => !said.includes(word));
    line(outcome === 'succeeded' && !missing.length, `${hash} ${outcome}, ${call.described ? call.intent : call.not_described}${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
  } catch (error) {
    line(false, `${hash} ${(error as Error).message}`);
  }
}

const report = JSON.parse(fs.readFileSync('docs/descriptor-check.json', 'utf8'));
console.log(`\nDescriptor report of ${report.read.slice(0, 10)}, computed again (transactions of others, on ${report.network}):`);
for (const { id, file, title } of report.descriptors) {
  const descriptor = parseDescriptor(fs.readFileSync(file, 'utf8'));
  for (const [i, saved] of report.results[id].entries()) {
    const again = await judge(report.transactions[i], report.answers, descriptor, report.network);
    line(isDeepStrictEqual(again, saved), `${title}: ${again.hash.slice(0, 8)}… ${again.result}`);
  }
}

console.log(failed ? `\n${failed} checks failed` : '\nAll checks passed');
process.exitCode = failed ? 1 : 0;
