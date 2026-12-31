// The parts that talk to Horizon and RPC, against a local server that can answer, fail or stay silent.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import type { Json } from '../src/core.ts';
import { specFromEntries } from '../src/load.ts';
import { ExplainError, explain, rpcReader, type Network, type Options, type Reader } from '../src/index.ts';
import { reason, shown } from './helpers.ts';

const bytes = (n: number) => new Uint8Array(32).fill(n) as any;
const ID = StrKey.encodeContract(bytes(3));
const TOKEN = StrKey.encodeContract(bytes(4));
const XLM = Asset.native().contractId(Networks.TESTNET);
const alice = Keypair.random();
const A = alice.publicKey();
const WASM = '11'.repeat(32);

/** Every request goes to `answer`; undefined means that nobody ever answers. */
async function node(t: TestContext, answer: (path: string, body: Json) => Json): Promise<Network> {
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    const result = answer(request.url!, body);
    if (result === undefined) return;
    response.statusCode = result.status ?? 200;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(body ? { jsonrpc: '2.0', id: body.id, ...result.json } : (result.json ?? {})));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { passphrase: Networks.TESTNET, rpc: url, horizon: url, timeout: 300 };
}
const entry = (data: Json, lastModifiedLedgerSeq = 5) => ({
  json: { result: { latestLedger: 9, entries: [{ key: xdr.LedgerKey.contractCode(new (xdr as any).LedgerKeyContractCode({ hash: bytes(0) })).toXdr('base64'), xdr: (xdr.LedgerEntryData as any).fromJson(data).toXdr('base64'), lastModifiedLedgerSeq }] } },
});

test('a node that never answers does not hang the explanation', async (t) => {
  const network = await node(t, () => undefined);
  const started = Date.now();
  await assert.rejects(explain('ab'.repeat(32), network), (e) => e instanceof ExplainError && e.code === 'unreachable');
  await assert.rejects(rpcReader(network).executable(XLM));
  assert.ok(Date.now() - started < 5000);
});

test('Horizon: 404 means not found, any other error is reported', async (t) => {
  let status = 404;
  const reader = rpcReader(await node(t, () => ({ status })));
  assert.equal(await reader.transaction('ab'.repeat(32)), null);
  for (status of [400, 429, 500]) await assert.rejects(reader.transaction('ab'.repeat(32)), new RegExp(String(status)));
});

test('Horizon: the result is passed on as it came', async (t) => {
  let successful: Json = true;
  const reader = rpcReader(await node(t, () => ({ json: { envelope_xdr: 'AAAA', ledger: 7, successful } })));
  for (successful of [true, false, undefined]) assert.equal((await reader.transaction('ab'.repeat(32)))!.successful, successful);
});

test('RPC: your own headers are sent', async (t) => {
  const seen: Json[] = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers['x-api-key']);
    response.end('{}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await assert.rejects(rpcReader({ passphrase: Networks.TESTNET, rpc: url, horizon: url, headers: { 'x-api-key': 'k' } }).executable(ID));
  assert.equal(seen[0], 'k');
});

test('RPC: the ledger in which an entry changed is kept, and a tag must hold a hash', async (t) => {
  let val: Json = { contract_instance: { executable: 'stellar_asset', storage: null } };
  let key: Json = 'ledger_key_contract_instance';
  const reader = rpcReader(await node(t, () => entry({ contract_data: { ext: 'v0', contract: ID, key, durability: 'persistent', val } }, 123)));
  assert.deepEqual(await reader.executable(ID), { executable: 'stellar_asset', modified: 123 });
  key = { executable_tag: 'v1' };
  val = { bytes: WASM };
  assert.deepEqual(await reader.taggedWasmHash(ID, 'v1'), { hash: WASM, modified: 123 });
  for (val of [{ bytes: 'abcd' }, { u32: 1 }]) await assert.rejects(reader.taggedWasmHash(ID, 'v1'), /32-byte hash/);
});

test('RPC: code that does not match its hash is refused', async (t) => {
  // The smallest Wasm module: a header and an empty "contractspecv0" section.
  const code = Buffer.concat([Buffer.from('0061736d01000000', 'hex'), Buffer.from([0, 15, 14]), Buffer.from('contractspecv0')]);
  const reader = rpcReader(await node(t, () => entry({ contract_code: { ext: 'v0', hash: WASM, code: code.toString('hex') } })));
  await assert.rejects(reader.spec(WASM), /different code/);
  await reader.spec(Buffer.from(hash(code)).toString('hex')).catch((e: Error) => assert.doesNotMatch(e.message, /different code/));
});

test('RPC: a missing function is not an error, a failing node is', async (t) => {
  let answer: Json = { json: { result: { latestLedger: 9, error: 'no such function' } } };
  const reader = rpcReader(await node(t, () => answer));
  assert.equal(await reader.getter(ID, 'symbol'), undefined);
  answer = { status: 429 };
  await assert.rejects(reader.getter(ID, 'symbol'));
});

/** A node that fails in the given ways, one per request, and then answers `good`. */
async function flaky(t: TestContext, fails: ('drop' | 'silent')[], good: Json) {
  const seen = { requests: 0 };
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const fail = fails[seen.requests++];
    if (fail === 'drop') return void request.socket.destroy();
    if (fail === 'silent') return;
    response.statusCode = good.status ?? 200;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(text ? { jsonrpc: '2.0', id: JSON.parse(text).id, ...good.json } : (good.json ?? {})));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, network: { passphrase: Networks.TESTNET, rpc: url, horizon: url, timeout: 1000 } };
}
const SAC = entry({ contract_data: { ext: 'v0', contract: ID, key: 'ledger_key_contract_instance', durability: 'persistent', val: { contract_instance: { executable: 'stellar_asset', storage: null } } } });
const SENT = { json: { envelope_xdr: 'AAAA', ledger: 7, successful: true } };

test('a dropped connection or a silent node is tried twice more, within the time limit', async (t) => {
  for (const fails of [['drop', 'drop'], ['silent']] as const) {
    const rpcNode = await flaky(t, [...fails], SAC);
    assert.equal((await rpcReader(rpcNode.network).executable(ID)).executable, 'stellar_asset');
    assert.equal(rpcNode.seen.requests, fails.length + 1);
    const horizon = await flaky(t, [...fails], SENT);
    assert.equal((await rpcReader(horizon.network).transaction('ab'.repeat(32)))!.ledger, 7);
    assert.equal(horizon.seen.requests, fails.length + 1);
  }
});

test('three failures are enough: no fourth try, and the time limit holds', async (t) => {
  const node = await flaky(t, ['silent', 'silent', 'silent', 'silent'], SENT);
  const started = Date.now();
  await assert.rejects(rpcReader(node.network).transaction('ab'.repeat(32)), (e) => e instanceof ExplainError && e.code === 'unreachable');
  assert.equal(node.seen.requests, 3);
  assert.ok(Date.now() - started < 1400, `took ${Date.now() - started} ms`);
});

test('an answer from the node is final, even when it is an error', async (t) => {
  for (const good of [{ status: 404 }, { status: 429 }, { status: 500 }, { json: { error: { code: -32602, message: 'bad' } } }]) {
    const node = await flaky(t, [], good);
    await assert.rejects(rpcReader(node.network).executable(ID));
    assert.equal(node.seen.requests, 1, JSON.stringify(good));
  }
  for (const status of [404, 500]) {
    const node = await flaky(t, [], { status });
    await rpcReader(node.network).transaction('ab'.repeat(32)).catch(() => {});
    assert.equal(node.seen.requests, 1, String(status));
  }
});

// ---------- explain() with a reader of our own ----------

const input = (name: string, type: Json) => ({ name, type });
const spec = specFromEntries([{ function_v0: { name: 'pay', inputs: [input('token', 'address'), input('amount', 'i128')] } }]);
const descriptor = {
  wasm_hashes: [WASM],
  functions: { pay: { intent: 'Pay', auth: ['token'], fields: [{ path: ['amount'], label: 'Amount', format: 'amount', token: { path: ['token'] } }] } },
};
type Call = { args?: any[]; contract?: string; name?: string; opSource?: string; code?: string[]; written?: boolean };
function build({ args, contract = ID, name = 'pay', opSource, code = [], written }: Call = {}) {
  const operation = Operation.invokeContractFunction({ contract, function: name, args: args ?? [new Address(TOKEN).toScVal(), nativeToScVal(700n, { type: 'i128' })], source: opSource });
  const keys = [new Contract(ID).getFootprint(), ...code.map((h) => (xdr.LedgerKey as any).fromJson({ contract_code: { hash: h } }))];
  const data = new SorobanDataBuilder();
  return new TransactionBuilder(new Account(A, '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(operation)
    .setSorobanData((written ? data.setReadWrite(keys) : data.setReadOnly(keys)).build())
    .setTimeout(0)
    .build();
}
/** The same transaction with its XDR-JSON changed, for what the SDK refuses to build. */
function altered(transaction: { toXDR(): string }, change: (tx: Json) => void) {
  const json = (xdr.TransactionEnvelope as any).fromXdr(transaction.toXDR(), 'base64').toJson();
  change(json.tx.tx);
  return { toXDR: (): string => (xdr.TransactionEnvelope as any).fromJson(json).toXdr('base64') };
}
function reader(change: Partial<Reader> = {}): Reader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    transaction: async () => null,
    executable: async (id) => (asked.push(id), { executable: { wasm: WASM }, modified: 50 }),
    taggedWasmHash: async () => assert.fail('not used'),
    spec: async () => spec,
    getter: async (_, name) => (name === 'decimals' ? 2 : name === 'symbol' ? 'T' : undefined),
    ...change,
  };
}
const run = (tx: { toXDR(): string }, r: Reader, options: Options = {}) => explain(tx.toXDR(), 'testnet', { descriptors: [descriptor], reader: r, ...options });
const amount = (result: Awaited<ReturnType<typeof run>>) => shown(result.operations[0].invocation).fields[0].value;

test('a token reads as unverified, unless you vouch for it', async () => {
  assert.equal(amount(await run(build(), reader())), '7 T (unverified)');
  const trusted = { tokens: { [TOKEN]: { symbol: 'GOOD', decimals: 2 } } };
  assert.equal(amount(await run(build(), reader(), trusted)), '7 GOOD');
  const disagrees = reader({ getter: async (_, name) => (name === 'decimals' ? 3 : 'T') });
  assert.match(reason((await run(build(), disagrees, trusted)).operations[0].invocation), /different decimals/);
});

test('a token that could not be read is reported, not hidden', async () => {
  const failing = reader({ getter: async (_, name) => (name === 'decimals' ? Promise.reject(new Error('429')) : 'T') });
  const result = await run(build(), failing);
  assert.equal(amount(result), `700 (raw units of ${TOKEN})`);
  assert.match(result.problems[0], /could not read decimals \(429\)/);
});

test('only called contracts and tokens in use are looked up, with a limit', async () => {
  const many = Array.from({ length: 300 }, (_, i) => StrKey.encodeContract(Buffer.alloc(32, 0).fill(i % 256, 0, 1).fill(i >> 8, 1, 2) as any));
  const quiet = reader();
  await run(build({ args: [new Address(TOKEN).toScVal(), nativeToScVal(many.map((c) => new Address(c)))] }), quiet);
  assert.deepEqual(new Set(quiet.asked), new Set([ID]));

  const invocation = (contract_address: string, sub_invocations: Json[] = []) => ({ function: { contract_fn: { contract_address, function_name: 'x', args: [] } }, sub_invocations });
  const auth = (xdr.SorobanAuthorizationEntry as any).fromJson({ credentials: 'source_account', root_invocation: invocation(ID, many.map((c) => invocation(c))) });
  const tx = new TransactionBuilder(new Account(A, '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: ID, function: 'pay', args: [], auth: [auth] }))
    .setTimeout(0)
    .build();
  const loud = reader();
  const result = await run(tx, loud);
  assert.equal(new Set(loud.asked).size, 40);
  assert.match(result.problems[0], /more than 40 contracts/);
});

test('a muxed source counts as its account, and an operation can have its own', async () => {
  const muxed = new MuxedAccount(new Account(A, '1'), '7').accountId();
  const other = Keypair.random().publicKey();
  const authorizer = async (opSource?: string) => {
    const tx = altered(build({ opSource }), (body) => {
      body.source_account = muxed;
      const invoke = body.operations[0].body.invoke_host_function;
      invoke.auth = [{ credentials: 'source_account', root_invocation: { function: { contract_fn: invoke.host_function.invoke_contract }, sub_invocations: [] } }];
    });
    return (await run(tx, reader())).operations[0].auth![0].credentials.address;
  };
  assert.equal(await authorizer(), A);
  assert.equal(await authorizer(other), other);
});

test('memo, fee and source are part of the summary', async () => {
  const tx = altered(build(), (body) => (body.memo = { text: 'hola' }));
  assert.deepEqual((await run(tx, reader())).summary, { source: A, max_fee: '0.00001 XLM', memo: '{"text":"hola"}', others: [] });
  assert.equal((await run(build(), reader())).summary!.memo, undefined);
});

// ---------- transactions that already ran ----------

const past = (tx: { toXDR(): string }, modified: number | undefined, more: Partial<Reader> = {}, successful = true) =>
  run(tx, reader({ transaction: async () => ({ envelope: tx.toXDR(), ledger: 100, successful }), executable: async (id) => ({ executable: { wasm: id === ID ? WASM : '22'.repeat(32) }, modified }), ...more }));
const isDescribed = async (result: ReturnType<typeof past>) => (await result).operations[0].invocation.described;

test('only an entry that changed before the transaction is trusted', async () => {
  assert.equal(await isDescribed(past(build(), 99)), true);
  for (const modified of [100, 101, undefined]) assert.equal(await isDescribed(past(build(), modified)), false);
});

test('the footprint names the code that ran, wherever it is declared', async () => {
  assert.equal(await isDescribed(past(build({ code: [WASM] }), 150)), true);
  assert.equal(await isDescribed(past(build({ code: [WASM], written: true }), 150)), true);
  // The footprint declares ID; the call goes to another contract.
  const elsewhere = { executable: async (id: string) => ({ executable: id === ID ? 'stellar_asset' : { wasm: WASM }, modified: 150 }) };
  assert.equal(await isDescribed(past(build({ code: [WASM], contract: TOKEN }), 150, elsewhere)), false);
});

test('with another contract in the footprint, the code may be its own', async () => {
  const tx = altered(build({ code: [WASM] }), (body) =>
    body.ext.v1.resources.footprint.read_only.push((new Contract(TOKEN).getFootprint() as any).toJson()),
  );
  assert.equal(await isDescribed(past(tx, 150)), false);
  const withAsset = { executable: async (id: string) => ({ executable: id === ID ? { wasm: WASM } : 'stellar_asset', modified: 150 }) };
  assert.equal(await isDescribed(past(tx, 150, withAsset)), true);
});

test('when Horizon cannot answer, the outcome is unknown', async () => {
  const result = await run(build(), reader({ transaction: async () => Promise.reject(new Error('offline')) }));
  assert.equal(result.outcome, 'unknown');
  assert.match(result.problems[0], /already ran/);
  assert.equal((await run(build(), reader())).outcome, 'not_found');
});

test('what deserves attention is in one list', async () => {
  const fake = new Asset('USDC', A);
  const id = fake.contractId(Networks.TESTNET);
  const args = [new Address(A).toScVal(), new Address(A).toScVal(), nativeToScVal(5n, { type: 'i128' })];
  const tx = build({ contract: id, name: 'transfer', args });
  const asset = { executable: async () => ({ executable: 'stellar_asset' }), getter: async () => `USDC:${A}` };
  assert.match((await run(tx, reader(asset))).warnings.join(), /NOT issued by Circle/);
  assert.match((await past(tx, 1, asset, false)).warnings[0], /failed/);
  assert.deepEqual((await run(build(), reader())).warnings, []);
});
