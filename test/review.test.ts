// One test for each problem found in the independent reviews of 26 December.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account, Address, Asset, BASE_FEE, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { display, type Context } from '../src/core.ts';
import { parseDescriptor, specFromEntries } from '../src/load.ts';
import { explain, type Reader } from '../src/network.ts';
import { authEntry, operation, parseEnvelope } from '../src/transaction.ts';
import { warnings } from '../src/warnings.ts';
import { shown as described } from './helpers.ts';

const WASM = '11'.repeat(32);
const ID = StrKey.encodeContract(new Uint8Array(32).fill(3) as any);
const TOKEN = StrKey.encodeContract(new Uint8Array(32).fill(4) as any);
const XLM = Asset.native().contractId(Networks.TESTNET);
const [alice, bob] = [Keypair.random(), Keypair.random()];
const [A, B] = [alice.publicKey(), bob.publicKey()];
const input = (name: string, type: string) => ({ doc: '', name, type });
const spec = specFromEntries([{ function_v0: { doc: '', name: 'pay', inputs: [input('token', 'address'), input('amount', 'i128')], outputs: [] } }]);

const field = { path: ['amount'], label: 'Safe refund', format: 'amount', token: { path: ['token'] } };
function context(fields: any[], more: Partial<Context> = {}): Context {
  return {
    network: Networks.TESTNET,
    contracts: { [ID]: { kind: 'wasm', wasm_hash: WASM } },
    specs: { [WASM]: spec },
    tokens: {},
    descriptors: [{ wasm_hashes: [WASM], functions: { pay: { intent: 'Pay', fields } } }],
    ...more,
  };
}
const pay = (token: string, amount = '700') => ({ contract_address: ID, function_name: 'pay', args: [{ address: token }, { i128: amount }] });
const shown = (tokens: Context['tokens']) => {
  const result = display(context([field], { tokens }), pay(TOKEN));
  return result.described ? result.fields[0].value : undefined;
};

test('a failed check never shows the words of the descriptor', () => {
  const result = display(context([field]), pay(A));
  assert.equal(result.described, false);
  assert.doesNotMatch(JSON.stringify(result), /Safe refund|"Pay"/);
});

test('a malformed descriptor makes the call raw, it does not break the explanation', () => {
  const { token, ...noToken } = field;
  for (const bad of [{ ...noToken, format: ['amount'] }, { ...field, format: { toString: 1 } }, { ...field, path: [{ toString: 1 }] }]) {
    const result = display(context([bad]), pay(TOKEN));
    assert.equal(result.described, false);
    assert.equal(result.raw.length, 2);
  }
});

test('a Stellar asset name that is not valid leaves the call raw', () => {
  for (const asset of ['USDC:notakey', 'native:', 'WAYTOOLONGCODE:' + A]) {
    assert.equal(display(context([], { contracts: { [ID]: { kind: 'stellar_asset', asset } } }), pay(TOKEN)).described, false);
  }
});

test('an unverified Stellar Asset Contract takes no name from the token table', () => {
  const ctx = context([field], { tokens: { [TOKEN]: { decimals: 2, symbol: 'USDC', source: 'curated' } } });
  ctx.contracts[TOKEN] = { kind: 'stellar_asset', asset: `USDC:${A}` };
  assert.equal(described(display(ctx, pay(TOKEN))).fields[0].value, `700 (raw units of ${TOKEN})`);
});

test('decimals that disagree or are not whole numbers never scale an amount', () => {
  assert.equal(shown({ [TOKEN]: { decimals: 40, second_source_decimals: 7 } }), undefined);
  assert.equal(shown({ [TOKEN]: { decimals: 2.5, symbol: 'T' } }), `700 (raw units of ${TOKEN})`);
});

test('a token symbol cannot fake an issuer, an amount or a blank', () => {
  for (const symbol of ['USDC (GA5ZSE...KZVN)', 'XLM (native asset)', '000 USDC', 'USDC ', ' ']) {
    assert.equal(shown({ [TOKEN]: { decimals: 0, symbol } }), `700 ${TOKEN} (unverified)`);
  }
});

test('a name that only the token claims comes with its full contract ID', () => {
  const result = display(context([field], { tokens: { [TOKEN]: { decimals: 0, symbol: 'USDC' } } }), pay(TOKEN));
  assert.deepEqual(described(result).token_claims, [{ symbol: 'USDC', contract: TOKEN }]);
});

test('delegates who sign for an address are listed, nested ones too', () => {
  const [C, D] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  const entry = {
    credentials: {
      address_with_delegates: {
        address_credentials: { address: A, nonce: '1', signature_expiration_ledger: 5, signature: 'void' },
        delegates: [{ address: C, signature: 'void', nested_delegates: [{ address: D, signature: 'void', nested_delegates: [] }] }],
      },
    },
    root_invocation: { function: { contract_fn: pay(TOKEN) }, sub_invocations: [] },
  };
  assert.deepEqual(authEntry(context([]), entry, undefined, false).credentials.delegates, [C, D]);
});

test('only an identical call counts as the call already shown', () => {
  const entry = (args: any[]) => ({ credentials: 'source_account', root_invocation: { function: { contract_fn: { ...pay(TOKEN), args } }, sub_invocations: [] } });
  const call = { ...pay(TOKEN), args: [{ symbol: '5' }] };
  const [same, different] = operation(context([]), { host: { invoke_contract: call }, auth: [entry([{ symbol: '5' }]), entry([{ u32: 5 }])], source: A }).auth!;
  assert.equal(same.same_call, true);
  assert.equal(different.same_call, undefined);
});

// ---------- whole transactions ----------

const args = (amount: bigint) => [new Address(A).toScVal(), new Address(B).toScVal(), nativeToScVal(amount, { type: 'i128' })];
const transfer = (amount = 10_000_000n) => Operation.invokeContractFunction({ contract: XLM, function: 'transfer', args: args(amount) });
function build(operations = [transfer()]) {
  const builder = new TransactionBuilder(new Account(A, '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET });
  for (const o of operations) builder.addOperation(o);
  return builder.setTimeout(0).build();
}
const id = (tx: { hash(): Uint8Array }) => Buffer.from(tx.hash()).toString('hex');
const reader = (found: Awaited<ReturnType<Reader['transaction']>> = null): Reader => ({
  transaction: async () => found,
  executable: async () => ({ executable: 'stellar_asset' }),
  taggedWasmHash: async () => assert.fail('not used'),
  spec: async () => assert.fail('not used'),
  getter: async () => 'native',
});

test('a transaction that failed is reported as failed', async () => {
  const tx = build();
  for (const [successful, outcome] of [[true, 'succeeded'], [false, 'failed'], [undefined, 'ran']] as const) {
    assert.equal((await explain(id(tx), 'testnet', { reader: reader({ envelope: tx.toXDR(), ledger: 77, successful }) })).outcome, outcome);
  }
});

test('a different transaction than the one asked for is not shown', async () => {
  const answer = reader({ envelope: build([transfer(5n)]).toXDR(), ledger: 77, successful: true });
  await assert.rejects(explain(id(build()), 'testnet', { reader: answer }), /different transaction/);
});

test('other operations are listed and then nothing is described', async () => {
  const tx = build([Operation.payment({ destination: B, asset: Asset.native(), amount: '9999' }), transfer()]);
  const result = await explain(tx.toXDR(), 'testnet', { reader: reader() });
  assert.equal(result.summary!.others.length, 1);
  assert.match(result.summary!.others[0], /payment/);
  assert.equal(result.operations[0].invocation.described, false);
  assert.match(result.warnings[0], /other operations/);
});

test('a contract that only calls itself like a known asset gets a warning', () => {
  const claims = (symbol: string) => warnings(display(context([field], { tokens: { [TOKEN]: { decimals: 0, symbol } } }), pay(TOKEN)), Networks.TESTNET);
  for (const symbol of ['USDC', 'usdc.e', 'EURC', 'XLM', 'wXLM']) assert.match(claims(symbol)[0], /It is not/);
  assert.deepEqual(claims('KALE'), []);
});

test('a fee bump shows who pays and is found by its inner hash', async () => {
  const tx = build();
  tx.sign(alice);
  const bump = TransactionBuilder.buildFeeBumpTransaction(bob, '10000000', tx, Networks.TESTNET);
  const result = await explain(id(tx), 'testnet', { reader: reader({ envelope: bump.toXDR(), ledger: 77, successful: true }) });
  assert.equal(result.summary!.fee_payer, B);
  assert.equal(result.summary!.source, A);
  assert.equal(result.summary!.max_fee, '2 XLM');
  assert.equal(result.signatures, 1);
});

test('a token that changed after the transaction is not scaled with its decimals of today', async () => {
  const call = Operation.invokeContractFunction({ contract: ID, function: 'pay', args: [new Address(TOKEN).toScVal(), nativeToScVal(700n, { type: 'i128' })] });
  const descriptor = parseDescriptor(JSON.stringify({ version: 1, wasm_hashes: [WASM], functions: { pay: { intent: 'Pay', fields: [field] } } }));
  const tx = build([call]);
  const answer: Reader = {
    ...reader({ envelope: tx.toXDR(), ledger: 100, successful: true }),
    executable: async (contract) => ({ executable: { wasm: WASM }, modified: contract === TOKEN ? 150 : 50 }),
    spec: async () => spec,
    getter: async (_, name) => (name === 'decimals' ? 2 : 'EVIL'),
  };
  const [op] = (await explain(tx.toXDR(), 'testnet', { descriptors: [descriptor], reader: answer })).operations;
  assert.equal(described(op.invocation).fields[0].value, `700 (raw units of ${TOKEN})`);
});

test('CAP-85: a referenced executable is resolved, and refused if it changed after the transaction', async () => {
  const call = Operation.invokeContractFunction({ contract: ID, function: 'pay', args: [new Address(TOKEN).toScVal(), nativeToScVal(700n, { type: 'i128' })] });
  const descriptor = parseDescriptor(JSON.stringify({ version: 1, wasm_hashes: [WASM], functions: { pay: { intent: 'Pay', fields: [] } } }));
  const tx = build([call]);
  const isDescribed = async (tagModified: number) => {
    const answer: Reader = {
      ...reader({ envelope: tx.toXDR(), ledger: 100, successful: true }),
      executable: async () => ({ executable: { external_ref: { executable_owner: TOKEN, tag: 'v1' } }, modified: 50 }),
      taggedWasmHash: async (owner, tag) => {
        assert.deepEqual([owner, tag], [TOKEN, 'v1']);
        return { hash: WASM, modified: tagModified };
      },
      spec: async () => spec,
    };
    return (await explain(tx.toXDR(), 'testnet', { descriptors: [descriptor], reader: answer })).operations[0].invocation.described;
  };
  assert.equal(await isDescribed(60), true);
  assert.equal(await isDescribed(150), false);
});

test('an envelope in the old format is read too', () => {
  const { tx } = (xdr.TransactionEnvelope as any).fromXdr(build().toXDR(), 'base64').toJson().tx;
  const { source_account, cond, ext, ...rest } = tx;
  const key = Buffer.from(StrKey.decodeEd25519PublicKey(A)).toString('hex');
  const old = (xdr.TransactionEnvelope as any).fromJson({ tx_v0: { tx: { ...rest, source_account_ed25519: key, time_bounds: null, ext: 'v0' }, signatures: [] } });
  const [op] = parseEnvelope(old.toXdr('base64'));
  assert.equal(op.source, A);
  assert.equal(op.host.invoke_contract.function_name, 'transfer');
});

test('the page warns about names that copy XLM or a Circle asset, and only then', () => {
  const transferOf = (issued: Asset, network: string) => {
    const contract = issued.contractId(network);
    const claimed = issued.isNative() ? 'native' : `${issued.getCode()}:${issued.getIssuer()}`;
    const ctx = context([], { network, contracts: { [contract]: { kind: 'stellar_asset', asset: claimed } } });
    return display(ctx, { contract_address: contract, function_name: 'transfer', args: args(5n).map((v: any) => v.toJson()) });
  };
  const main = Networks.PUBLIC;
  const circle = 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2';
  assert.match(warnings(transferOf(new Asset('XLM', A), main), Networks.PUBLIC)[0], /NOT the native XLM/);
  assert.match(warnings(transferOf(new Asset('usdc', A), main), Networks.PUBLIC)[0], /NOT issued by Circle/);
  assert.match(warnings(transferOf(new Asset('EURC', A), main), Networks.PUBLIC)[0], /NOT issued by Circle/);
  for (const good of [Asset.native(), new Asset('EURC', circle), new Asset('KALE', A)]) {
    assert.deepEqual(warnings(transferOf(good, main), Networks.PUBLIC), []);
  }
});

test('the page warns about an allowance without a practical limit', () => {
  const approve = (amount: bigint) =>
    display(context([], { contracts: { [XLM]: { kind: 'stellar_asset', asset: 'native' } } }), {
      contract_address: XLM,
      function_name: 'approve',
      args: [{ address: A }, { address: B }, { i128: String(amount) }, { u32: 5 }],
    });
  assert.deepEqual(warnings(approve(2n ** 63n - 1n), Networks.TESTNET), ['This allowance has practically no limit.']);
  assert.deepEqual(warnings(approve(10_000_000n), Networks.TESTNET), []);
});
