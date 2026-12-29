// What must never go wrong: a description that is not backed by the ledger.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import type { Display } from '../src/core.ts';
import { parseDescriptor, specFromEntries } from '../src/load.ts';
import { explain, rpcReader, type Reader } from '../src/network.ts';
import { reason, shown } from './helpers.ts';
import { savedReader, type Example } from '../web/saved.ts';

const file = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const descriptors = ['front', 'router'].map((name) => parseDescriptor(file(`descriptors/aquarius-${name}.json`)));
const examples: Example[] = JSON.parse(file('web/examples.json'));
const example = (id: string) => structuredClone(examples.find((e) => e.id === id)!);
const run = (e: Example, reader = savedReader(e.ledger)) => explain(e.xdr, e.network, { descriptors, reader });
const first = async (e: Example) => (await run(e)).operations[0].invocation;
const value = (display: Display, label: string) => shown(display).fields.find((f) => f.label === label)?.value;

test('an unsigned approve is explained before signing', async () => {
  const result = await run(example('approve'));
  assert.equal(result.signatures, 0);
  assert.equal(shown(result.operations[0].invocation).intent, 'Approve token spending');
  assert.equal(value(result.operations[0].invocation, 'Allowance'), '1000 XLM');
});

test('a fake USDC keeps its issuer visible', async () => {
  const e = example('fake');
  const issuer = Object.values(e.ledger)[0].name!.split(':')[1];
  assert.equal(value(await first(e), 'Amount'), `100 USDC (${issuer})`);
});

test('a contract that claims to be another asset is not described', async () => {
  const e = example('approve');
  Object.values(e.ledger)[0].name = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  assert.equal((await first(e)).described, false);
});

test('a W address is shown in full', async () => {
  assert.match(value(await first(example('muxed')), 'Recipient')!, /^W[A-Z2-7]{68}$/);
});

test('a contract without descriptor shows raw data only', async () => {
  const display = await first(example('unknown'));
  assert.equal(display.described, false);
  assert.equal(display.not_described, 'no descriptor for this Wasm');
  assert.ok(display.raw.length > 0);
});

test('if the network cannot be read, nothing is guessed', async () => {
  const e = example('approve');
  const result = await run(e, savedReader({}));
  assert.equal(result.operations[0].invocation.described, false);
  assert.equal(result.problems.length, 1);
});

test('a real Aquarius swap uses its descriptor, including what it authorizes', async () => {
  const [op] = (await run(example('aquarius'))).operations;
  assert.equal(shown(op.invocation).intent, 'Swap tokens');
  assert.equal(value(op.invocation, 'You pay'), '1 XLM');
  assert.equal(op.auth![0].tree.sub_invocations![0].display.described, true);
});

test('an upgraded contract loses the old description', async () => {
  const e = example('aquarius');
  for (const entry of Object.values(e.ledger)) if (entry.executable.wasm) entry.executable.wasm = '00'.repeat(32);
  assert.equal((await first(e)).described, false);
});

test('bad input gets a clear message', async () => {
  await assert.rejects(explain('  ', 'testnet', { descriptors, reader: savedReader({}) }), /Paste a transaction/);
  await assert.rejects(explain('hello', 'testnet', { descriptors, reader: savedReader({}) }), /not a transaction envelope/);
  const payment = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
  await assert.rejects(explain(payment.toXDR(), 'testnet', { descriptors, reader: savedReader({}) }), /does not call any contract/);
});

test('the network reader decodes ledger entries, including CAP-85 references', async (t) => {
  const id = Asset.native().contractId(Networks.TESTNET);
  const data = (key: unknown, val: unknown) => ({
    entries: [{ val: (xdr.LedgerEntryData as any).fromJson({ contract_data: { ext: 'v0', contract: id, key, durability: 'persistent', val } }) }],
  });
  const instance = (executable: unknown) => data('ledger_key_contract_instance', { contract_instance: { executable, storage: null } });
  const answers = [instance('stellar_asset'), instance({ wasm: 'ab'.repeat(32) }), instance({ external_ref: { executable_owner: id, tag: 'v1' } }), data({ executable_tag: 'v1' }, { bytes: 'cd'.repeat(32) })];
  t.mock.method(rpc.Server.prototype, 'getLedgerEntries', async () => answers.shift());
  t.mock.method(rpc.Server.prototype, 'simulateTransaction', async () => ({ result: { retval: nativeToScVal('native') } }));

  const reader = rpcReader('testnet');
  assert.equal((await reader.executable(id)).executable, 'stellar_asset');
  assert.deepEqual((await reader.executable(id)).executable, { wasm: 'ab'.repeat(32) });
  assert.deepEqual((await reader.executable(id)).executable, { external_ref: { executable_owner: id, tag: 'v1' } });
  assert.equal((await reader.taggedWasmHash(id, 'v1')).hash, 'cd'.repeat(32));
  assert.equal(await reader.getter(id, 'name'), 'native');
});

test('the network reader asks Horizon whether a transaction already ran', async (t) => {
  const answers = [new Response('', { status: 404 }), Response.json({ envelope_xdr: 'AAAA', ledger: 77, successful: true })];
  t.mock.method(globalThis, 'fetch', async () => answers.shift()!);
  const reader = rpcReader('testnet');
  assert.equal(await reader.transaction('ab'.repeat(32)), null);
  assert.deepEqual(await reader.transaction('ab'.repeat(32)), { envelope: 'AAAA', ledger: 77, successful: true });
});

// ---------- a small contract of our own, for the cases the examples do not reach ----------

const OLD = '11'.repeat(32);
const NEW = '22'.repeat(32);
const ID = StrKey.encodeContract(new Uint8Array(32).fill(3) as any);
const TOKEN = StrKey.encodeContract(new Uint8Array(32).fill(4) as any);
const input = (name: string, type: string) => ({ doc: '', name, type });
const spec = specFromEntries([
  { function_v0: { doc: '', name: 'pay', inputs: [input('token', 'address'), input('amount', 'i128')], outputs: [] } },
  { function_v0: { doc: '', name: 'send', inputs: [input('amount', 'i128')], outputs: [] } },
]);
const own = parseDescriptor(
  JSON.stringify({
    version: 1,
    wasm_hashes: [OLD],
    functions: {
      pay: { intent: 'Pay', fields: [{ path: ['amount'], label: 'Amount', format: 'amount', token: { path: ['token'] } }] },
      send: { intent: 'Send', fields: [{ path: ['amount'], label: 'Amount', format: 'amount', token: { self: true } }] },
    },
  }),
);

/** `pay(TOKEN, 7)` or `send(7)` on ID, declaring the given code entries in its footprint. */
function envelope(name: 'pay' | 'send', code: string[]) {
  const args = [...(name === 'pay' ? [new Address(TOKEN).toScVal()] : []), nativeToScVal(7n, { type: 'i128' })];
  const keys = [new Contract(ID).getFootprint(), ...code.map((hash) => (xdr.LedgerKey as any).fromJson({ contract_code: { hash } }))];
  return new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: ID, function: name, args }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(0)
    .build()
    .toXDR();
}

function fake(change: Partial<Reader> & { ran?: { modified: number; current: string; successful?: boolean } }): Reader {
  const { ran, ...over } = change;
  return {
    transaction: async () => (ran ? { envelope: '', ledger: 100, successful: ran.successful ?? true } : null),
    executable: async (id) => ({ executable: { wasm: id === ID ? (ran?.current ?? OLD) : NEW }, modified: ran?.modified }),
    taggedWasmHash: async () => assert.fail('not used'),
    spec: async () => spec,
    getter: async () => undefined,
    ...over,
  };
}

const read = async (xdrText: string, reader: Reader) => explain(xdrText, 'testnet', { descriptors: [own], reader });

test('a sent transaction is shown for the code that ran, not the code there now', async () => {
  const result = await read(envelope('send', [OLD]), fake({ ran: { modified: 150, current: NEW } }));
  assert.equal(result.ledger, 100);
  assert.equal(shown(result.operations[0].invocation).intent, 'Send');
});

test('if the code that ran cannot be confirmed, the current descriptor is not used', async () => {
  for (const [code, successful] of [[[OLD, NEW], true], [[], true], [[OLD], false]] as const) {
    const result = await read(envelope('send', [...code]), fake({ ran: { modified: 150, current: OLD, successful } }));
    assert.match(reason(result.operations[0].invocation), /cannot be confirmed/);
  }
});

test('a contract unchanged since the transaction keeps its description', async () => {
  const result = await read(envelope('send', [OLD, NEW]), fake({ ran: { modified: 99, current: OLD } }));
  assert.equal(result.operations[0].invocation.described, true);
});

test('a Stellar Asset Contract cannot change, so it is described for sent transactions too', async () => {
  const e = example('approve');
  const reader = { ...savedReader(e.ledger), transaction: async () => ({ envelope: e.xdr, ledger: 1, successful: true }) };
  assert.equal((await run(e, reader)).operations[0].invocation.described, true);
});

test('if Horizon cannot say whether a transaction ran, that is reported', async () => {
  const reader = fake({
    transaction: async () => {
      throw new Error('offline');
    },
  });
  assert.match((await read(envelope('send', [OLD]), reader)).problems[0], /already ran/);
});

test('an amount that cannot be scaled says which token it is in', async () => {
  const result = await read(envelope('pay', []), fake({}));
  assert.equal(value(result.operations[0].invocation, 'Amount'), `7 (raw units of ${TOKEN})`);
});

test('a symbol that is not text is never shown, and the call goes raw', async () => {
  const reader = fake({ getter: async (_, name) => (name === 'decimals' ? 7 : new Uint8Array([0xff])) });
  assert.match(reason((await read(envelope('send', []), reader)).operations[0].invocation), /symbol/);
});

test('a single authorization (signAuthEntry) shows who signs and until when', async () => {
  const { authorization, operations } = await run(example('authorization'));
  assert.equal(operations.length, 0);
  assert.equal(authorization!.credentials.signature_expiration_ledger, 3_000_000);
  assert.match(authorization!.credentials.address!, /^G/);
  const { display } = authorization!.tree;
  assert.equal(shown(display).intent, 'Approve token spending');
  assert.equal(value(display, 'Allowance'), '250 XLM');
});

test('an authorization that names no address is never described', async () => {
  const e = example('authorization');
  const json: any = (xdr as any).HashIdPreimage.fromXdr(e.xdr, 'base64').toJson();
  const { address, ...legacy } = json.soroban_authorization_with_address;
  e.xdr = (xdr as any).HashIdPreimage.fromJson({ soroban_authorization: legacy }).toXdr('base64');
  assert.equal((await run(e)).authorization!.tree.display.described, false);
});

test('an authorization made for another network is rejected', async () => {
  const e = { ...example('authorization'), network: 'mainnet' as const };
  await assert.rejects(run(e), /not for mainnet/);
});

test('a deployment still shows what it asks you to authorize', async () => {
  const xlm = Asset.native().contractId(Networks.TESTNET);
  const [from, to] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  const creation = {
    contract_id_preimage: { address: { address: from, salt: '00'.repeat(32) } },
    executable: { wasm: NEW },
    constructor_args: [],
  };
  const args = [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(50_000_000n, { type: 'i128' })].map((v) => v.toJson());
  const auth = (xdr.SorobanAuthorizationEntry as any).fromJson({
    credentials: 'source_account',
    root_invocation: {
      function: { create_contract_v2_host_fn: creation },
      sub_invocations: [{ function: { contract_fn: { contract_address: xlm, function_name: 'transfer', args } }, sub_invocations: [] }],
    },
  });
  const tx = new TransactionBuilder(new Account(from, '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeHostFunction({ func: (xdr.HostFunction as any).fromJson({ create_contract_v2: creation }), auth: [auth] }))
    .setTimeout(0)
    .build()
    .toXDR();
  const reader = fake({
    executable: async () => ({ executable: 'stellar_asset' }),
    getter: async () => 'native',
  });
  const [op] = (await read(tx, reader)).operations;
  assert.equal(op.invocation.described, false);
  const [below] = op.auth![0].tree.sub_invocations!;
  assert.equal(shown(below.display).intent, 'Send tokens');
});
