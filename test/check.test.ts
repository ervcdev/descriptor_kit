// What a description shows against what left the accounts that authorized it. All events are invented.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { Asset, Networks, StrKey } from '@stellar/stellar-sdk';
import savedExamples from '../web/examples.json' with { type: 'json' };
import { savedReader, type Example } from '../web/saved.ts';
import { judge } from '../scripts/replay.ts';
import { check } from '../src/check.ts';
import type { Json } from '../src/core.ts';
import { explain, parseDescriptor, type Explanation } from '../src/index.ts';
import { shown } from './helpers.ts';

const read = (file: string) => fs.readFileSync(new URL(`../descriptors/${file}`, import.meta.url), 'utf8');
const example = (savedExamples as unknown as Example[]).find((e) => e.id === 'aquarius')!;

/** The saved Aquarius swap, explained with one descriptor, as if it had already run. */
async function swap(file = 'aquarius-front.json'): Promise<Explanation> {
  const explanation = await explain(example.xdr, 'mainnet', { descriptors: [parseDescriptor(read(file))], reader: savedReader(example.ledger) });
  return { ...explanation, outcome: 'succeeded' };
}

const PUBLIC = Networks.PUBLIC;
const XLM = Asset.native().contractId(PUBLIC);
const XRF_ASSET = 'XRF:GCHI6I3X62ND5XUMWINNNKXS2HPYZWKFQBZZYBSMHJ4MIP2XJXSZTXRF';
const XRF = new Asset('XRF', XRF_ASSET.split(':')[1]).contractId(PUBLIC);
const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as any);
const ROUTER = contract(1);
const FAKE = contract(2);
const USER = 'GDM22NKY7E67YQ25HDWZFQCNN3XUITQDXAWC5RAIUTCEJUQMJRNW5DHK';

const event = (emitter: string, topics: Json[], amount: bigint): Json => ({
  contract_id: emitter,
  type_: 'contract',
  body: { v0: { topics, data: { i128: String(amount) } } },
});
const transfer = (token: string, from: string, to: string, amount: bigint, asset?: string) =>
  event(token, [{ symbol: 'transfer' }, { address: from }, { address: to }, ...(asset ? [{ string: asset }] : [])], amount);

const pay = transfer(XLM, USER, ROUTER, 10_000_000n, 'native');
const receive = transfer(XRF, ROUTER, USER, 28_077_006n, XRF_ASSET);
const verdict = async (events: Json[] | undefined, file?: string) => check(await swap(file), events, PUBLIC);

test('a description carries its amounts as data: the token and the whole number', async () => {
  assert.deepEqual(shown((await swap()).operations[0].invocation).amounts, [
    { token: XLM, value: '10000000' },
    { token: XRF, value: '27796236' },
  ]);
});

test('what left is what was shown: MATCHES', async () => {
  const report = await verdict([pay, receive, transfer(XRF, ROUTER, contract(3), 5n, XRF_ASSET)]);
  assert.equal(report.result, 'MATCHES');
  assert.deepEqual(report.left, [{ token: XLM, value: '10000000', level: 'summary' }]);
});

test('each token that left says where a wallet shows it', async () => {
  const level = async (events: Json[], file?: string) => (await verdict(events, file)).left.map((l) => l.level);
  const altered = await verdict([pay], 'altered/aquarius-front-hides-payment.json');
  assert.deepEqual(altered.left.map((l) => l.level), ['authorization tree only']);
  assert.match(altered.reason, /the descriptor's summary omits this payment; it is visible only in the authorization tree/);
  // The tree authorizes a transfer of 1 XLM: more than that is shown nowhere, and neither is another token.
  assert.deepEqual(await level([pay, pay]), ['nowhere']);
  assert.deepEqual(await level([pay, transfer(FAKE, USER, ROUTER, 1n)]), ['summary', 'nowhere']);
  const hidden = await verdict([pay, transfer(FAKE, USER, ROUTER, 1n)], 'altered/aquarius-front-hides-payment.json');
  assert.match(hidden.reason, /1 of .* left.*nowhere/);
});

test('a token that left and is not shown: HIDDEN_OUTFLOW', async () => {
  const other = transfer(FAKE, USER, ROUTER, 1n);
  assert.equal((await verdict([pay, receive, other])).result, 'HIDDEN_OUTFLOW');
  assert.equal((await verdict([pay, receive], 'altered/aquarius-front-hides-payment.json')).result, 'HIDDEN_OUTFLOW');
});

test('more left than was shown: AMOUNT_MISMATCH, also when it goes in parts or is burned', async () => {
  assert.equal((await verdict([transfer(XLM, USER, ROUTER, 10_000_001n, 'native')])).result, 'AMOUNT_MISMATCH');
  assert.equal((await verdict([pay, pay])).result, 'AMOUNT_MISMATCH');
  const burn = event(XLM, [{ symbol: 'burn' }, { address: USER }, { string: 'native' }], 1n);
  assert.equal((await verdict([pay, burn])).result, 'AMOUNT_MISMATCH');
});

test('an event of a contract that is not the token does not count, and is not trusted', async () => {
  const forged = transfer(FAKE, USER, ROUTER, 999_000_000n, 'native');
  const report = await verdict([pay, receive, forged]);
  assert.equal(report.result, 'UNCLEAR');
  assert.deepEqual(report.left, [{ token: XLM, value: '10000000', level: 'summary' }]);
  assert.match(report.reason, /is not that asset/);
  // The same claim about somebody else's money changes nothing.
  assert.equal((await verdict([pay, transfer(FAKE, ROUTER, contract(3), 5n, 'native')])).result, 'MATCHES');
});

test('when it cannot be told it is UNCLEAR, never MATCHES', async () => {
  assert.equal((await verdict(undefined)).result, 'UNCLEAR');
  assert.equal(check({ ...(await swap()), outcome: 'failed' }, [pay], PUBLIC).result, 'UNCLEAR');
  const approve = event(XLM, [{ symbol: 'approve' }, { address: USER }, { address: FAKE }, { string: 'native' }], 5n);
  assert.equal((await verdict([pay, approve])).result, 'UNCLEAR');
  const odd = { contract_id: FAKE, body: { v0: { topics: [{ symbol: 'transfer' }], data: 'void' } } };
  assert.equal((await verdict([pay, odd])).result, 'UNCLEAR');
});

test('a call without a description: NOT_DESCRIBED', async () => {
  assert.equal((await verdict([pay], 'aquarius-router.json')).result, 'NOT_DESCRIBED');
});

test('other events, mints and what others pay are not the user’s outflow', async () => {
  const mint = event(FAKE, [{ symbol: 'mint' }, { address: USER }], 5n);
  const trade = event(ROUTER, [{ symbol: 'trade' }, { address: USER }], 5n);
  assert.equal((await verdict([pay, mint, trade, transfer(FAKE, ROUTER, contract(3), 9n), transfer(FAKE, USER, USER, 9n)])).result, 'MATCHES');
});

test('the page never loads an altered descriptor', () => {
  for (const file of fs.readdirSync(new URL('../web/', import.meta.url))) {
    assert.doesNotMatch(fs.readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8'), /altered\//);
  }
});

test('the saved report gives the same verdicts when computed again', async () => {
  const report = JSON.parse(fs.readFileSync(new URL('../docs/descriptor-check.json', import.meta.url), 'utf8'));
  for (const { id, file } of report.descriptors) {
    const descriptor = parseDescriptor(read(file.replace('descriptors/', '')));
    assert.equal(report.results[id].length, report.transactions.length);
    for (const [i, saved] of report.results[id].entries()) {
      assert.deepEqual(await judge(report.transactions[i], report.answers, descriptor, report.network), saved);
    }
  }
});
