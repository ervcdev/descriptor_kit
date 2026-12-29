// The rules of the draft one by one: every descriptor below is valid except for a single defect.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';
import { display, type Context, type Json } from '../src/core.ts';
import { parseDescriptor, specFromEntries } from '../src/load.ts';
import { authEntry, operation, preimageEntry } from '../src/transaction.ts';
import { reason, shown } from './helpers.ts';

const bytes = (n: number) => new Uint8Array(32).fill(n) as any;
const G = StrKey.encodeEd25519PublicKey(bytes(1));
const OTHER = StrKey.encodeEd25519PublicKey(bytes(2));
const ID = StrKey.encodeContract(bytes(3));
const TOKEN = StrKey.encodeContract(bytes(4));
const M = StrKey.encodeMed25519PublicKey(new Uint8Array(40).fill(1) as any);
const W = StrKey.encodeMuxedContract(new Uint8Array(40).fill(1) as any);
const B = StrKey.encodeClaimableBalance(new Uint8Array(33).fill(0) as any);
const WASM = '11'.repeat(32);

/** name: [type, a value that fits]. Together they are the arguments of `f`. */
const INPUTS: Record<string, [Json, Json]> = {
  addr: ['address', { address: G }],
  token: ['address', { address: TOKEN }],
  who: ['muxed_address', { address: G }],
  amount: ['i128', { i128: '700' }],
  n: ['u32', { u32: 5 }],
  when: ['u64', { u64: '86400' }],
  ok: ['bool', { bool: true }],
  text: ['string', { string: 'hi' }],
  list: [{ vec: { element_type: 'i128' } }, { vec: [{ i128: '1' }, { i128: '2' }, { i128: '3' }] }],
  addrs: [{ vec: { element_type: 'address' } }, { vec: [{ address: TOKEN }] }],
  pair: [{ tuple: { value_types: ['address', 'i128'] } }, { vec: [{ address: G }, { i128: '9' }] }],
  st: [{ udt: { name: 'S' } }, { map: [{ key: { symbol: 'size' }, val: { i128: '8' } }] }],
  ts: [{ udt: { name: 'T' } }, { vec: [{ address: G }, { i128: '7' }] }],
};
const inputs = Object.entries(INPUTS).map(([name, [type]]) => ({ name, type }));
const spec = specFromEntries([
  { function_v0: { name: 'f', inputs } },
  { function_v0: { name: 'twice', inputs: [{ name: 'a', type: 'u32' }] } },
  { function_v0: { name: 'twice', inputs: [{ name: 'b', type: 'u32' }] } },
  { udt_struct_v0: { name: 'S', fields: [{ name: 'size', type: 'i128' }, { name: 'note', type: { option: { value_type: 'u32' } } }, { name: 'tag', type: 'string' }] } },
  { udt_struct_v0: { name: 'T', fields: [{ name: '0', type: 'address' }, { name: '1', type: 'i128' }] } },
  { udt_struct_v0: { name: 'Empty', fields: [] } },
]);

const context = (f: Json, more: Partial<Context> = {}, name = 'f'): Context => ({
  contracts: { [ID]: { kind: 'wasm', wasm_hash: WASM } },
  specs: { [WASM]: spec },
  tokens: { [TOKEN]: { decimals: 2, symbol: 'T', source: 'curated' } },
  descriptors: [{ wasm_hashes: [WASM], functions: { [name]: f } }],
  ...more,
});
const call = (values: Record<string, Json> = {}) => ({
  contract_address: ID,
  function_name: 'f',
  args: Object.entries(INPUTS).map(([name, [, value]]) => values[name] ?? value),
});
const show = (f: Json, values?: Record<string, Json>, more?: Partial<Context>) => display(context(f, more), call(values));
const field = (more: Json) => ({ intent: 'Do', fields: [{ label: 'X', ...more }] });
const render = (more: Json, values?: Record<string, Json>, extra?: Partial<Context>) => shown(show(field(more), values, extra)).fields[0]?.value;

const AMOUNT = { path: ['amount'], format: 'amount', token: { path: ['token'] } };
const BOOL = { path: ['ok'], format: 'bool', true: 'Yes', false: 'No' };
const ENUM = { path: ['n'], format: 'enum', values: { '5': 'Five' } };
const PERCENT = { path: ['n'], format: 'percent', decimals: 2 };

test('§3 every format renders its value', () => {
  const cases: [Json, Record<string, Json>, string][] = [
    [AMOUNT, {}, '7 T'],
    [AMOUNT, { amount: { i128: '-5' } }, '-0.05 T'],
    [AMOUNT, { amount: { i128: '1050' } }, '10.5 T'],
    [BOOL, {}, 'Yes'],
    [BOOL, { ok: { bool: false } }, 'No'],
    [ENUM, {}, 'Five'],
    [PERCENT, { n: { u32: 1250 } }, '1250%'],
    [PERCENT, { n: { u32: 1 } }, '1%'],
    [{ ...PERCENT, decimals: 38 }, { n: { u32: 0 } }, '0%'],
    [{ path: ['when'], format: 'timestamp' }, {}, '1970-01-02T00:00:00Z'],
    [{ path: ['when'], format: 'timestamp' }, { when: { u64: '253402300799' } }, '9999-12-31T23:59:59Z'],
    [{ path: ['when'], format: 'duration' }, { when: { u64: '183845' } }, '2d 3h 4m 5s'],
    [{ path: ['when'], format: 'duration' }, { when: { u64: '0' } }, '0s'],
    [{ path: ['text'] }, {}, '{"string":"hi"}'],
    [{ path: ['addr'] }, {}, G],
    [{ path: ['ok'] }, {}, 'true'],
  ];
  for (const [f, values, expected] of cases) assert.equal(render(f, values), expected);
});

test('§2.1 paths reach vectors, tuples, tuple structs and structs', () => {
  const cases: [Json[], string | undefined][] = [
    [['list', 0], '1'],
    [['list', -1], '3'],
    [['list', -2], '2'],
    [['pair', 1], '9'],
    [['pair', -2], G],
    [['ts', 1], '7'],
    [['ts', -1], '7'],
    [['st', 'size'], '8'],
    [['st', 'note'], '"void"'],
    // Outside a vector: the field is left out and counted.
    [['list', 3], undefined],
    [['list', -4], undefined],
  ];
  for (const [path, expected] of cases) assert.equal(render({ path }), expected, JSON.stringify(path));
  assert.equal(shown(show(field({ path: ['n'] }))).omitted, inputs.length - 1);
  assert.equal(shown(show(field({ path: ['list', 3] }))).omitted, inputs.length);
});

test('§4.3 one defect makes the function descriptor invalid', () => {
  const ok = { path: ['n'], label: 'X' };
  const bad: Json[] = [
    'text',
    { fields: [ok] },
    { intent: '', fields: [ok] },
    { intent: 'Señal', fields: [ok] },
    { intent: 'Do', fields: [ok], extra: 1 },
    { intent: 'Do', fields: { length: 0 } },
    { intent: 'Do', fields: ['x'] },
    { intent: 'Do', auth: ['amount'] },
    { intent: 'Do', auth: ['who'] },
    { intent: 'Do', fields: [ok, ok] },
    { intent: 'Do', fields: [{ path: ['n'] }] },
    { intent: 'Do', fields: [{ ...ok, label: '' }] },
    ...[
      { extra: 1 },
      { path: [] },
      { path: 'n' },
      { path: ['nothing'] },
      { path: ['n', 0] },
      { path: ['list', 1.5] },
      { path: ['list', 2 ** 31] },
      { path: ['list', -(2 ** 31) - 1] },
      { path: ['list', 'x'] },
      { path: ['pair', 2] },
      { path: ['pair', -3] },
      { path: ['ts', 2] },
      { path: ['ts', '0'] },
      { path: ['st', 0] },
      { path: ['st', 'nothing'] },
      { format: 'nothing' },
      { format: 'toString' },
      { path: ['text'], format: 'timestamp' },
      { path: ['list'], format: 'percent', decimals: 1 },
      { token: { self: true } },
      { decimals: 2 },
      { true: 'Yes' },
      { false: 'No' },
      { values: { '5': 'Five' } },
      { ...AMOUNT, token: undefined },
      { ...AMOUNT, token: {} },
      { ...AMOUNT, token: 'self' },
      { ...AMOUNT, token: { self: false } },
      { ...AMOUNT, token: { self: true, path: ['token'] } },
      { ...AMOUNT, token: { other: 1 } },
      { ...AMOUNT, token: { path: ['n'] } },
      { ...PERCENT, decimals: 39 },
      { ...PERCENT, decimals: -1 },
      { ...PERCENT, decimals: 1.5 },
      { ...PERCENT, decimals: '2' },
      { path: ['n'], format: 'percent' },
      { ...BOOL, true: undefined },
      { ...BOOL, true: '' },
      { ...BOOL, false: 'Ñ' },
      { path: ['ok'], format: 'bool', true: 'Yes' },
      { ...ENUM, values: {} },
      { ...ENUM, values: ['a', 'b', 'c', 'd', 'e', 'f'] },
      { ...ENUM, values: { '5': '' } },
      { ...ENUM, values: { '5': 'Five', '05': 'Five' } },
      { ...ENUM, values: { '5': 'Five', '-0': 'Zero' } },
      { path: ['n'], format: 'enum' },
    ].map((defect) => ({ intent: 'Do', fields: [{ ...ok, ...defect }] })),
  ];
  for (const f of bad) assert.match(reason(show(f)), /^descriptor invalid: /, JSON.stringify(f));
  const twice = display(context({ intent: 'Do' }, {}, 'twice'), { contract_address: ID, function_name: 'twice', args: [] });
  assert.match(reason(twice), /2 functions named/);
});

test('§4.4 an argument of the wrong form makes the whole call raw', () => {
  const bad: [Json, Record<string, Json>][] = [
    [field({ path: ['addr'] }), { addr: { address: M } }],
    [field({ path: ['addr'] }), { addr: { address: B } }],
    [field({ path: ['addr'] }), { addr: { symbol: 'x' } }],
    [field({ path: ['who'] }), { who: { address: B } }],
    [field({ path: ['who'] }), { who: { u32: 1 } }],
    [field({ path: ['amount'] }), { amount: { u32: 700 } }],
    [field({ path: ['ok'] }), { ok: { u32: 1 } }],
    [field({ path: ['when'] }), { when: 'void' }],
    [field({ path: ['list', 0] }), { list: { map: [] } }],
    [field({ path: ['pair', 0] }), { pair: { vec: [{ address: G }] } }],
    [field({ path: ['ts', 0] }), { ts: { vec: [{ address: G }, { i128: '1' }, { i128: '2' }] } }],
    [field({ path: ['st', 'size'] }), { st: { vec: [] } }],
    [field({ path: ['st', 'size'] }), { st: { map: [] } }],
    [field({ path: ['st', 'tag'] }), {}],
    [field({ ...AMOUNT, token: { path: ['addr'] } }), {}],
    [field({ ...AMOUNT, token: { path: ['addrs', 1] } }), {}],
    [field({ path: ['when'], format: 'timestamp' }), { when: { u64: '253402300800' } }],
    [field(ENUM), { n: { u32: 6 } }],
    [{ intent: 'Do', auth: ['addr'] }, { addr: { address: M } }],
    [{ intent: 'Do', auth: ['addr'] }, { addr: { u32: 1 } }],
    [{ intent: 'Do', auth: ['addrs', 1] }, {}],
  ];
  for (const [f, values] of bad) {
    const why = reason(show(f, values));
    assert.doesNotMatch(why, /could not be checked|descriptor invalid/, JSON.stringify([f, values]));
  }
  for (const address of [G, ID, M, W]) assert.equal(render({ path: ['who'] }, { who: { address } }), address);
  const short = { ...call(), args: call().args.slice(1) };
  assert.match(reason(display(context(field({ path: ['n'] })), short)), /expected 13 arguments, got 12/);
});

test('§3.1 what a token says about itself is limited and marked', () => {
  const token = (meta: Json) => render(AMOUNT, {}, { tokens: { [TOKEN]: meta } });
  assert.equal(token({ decimals: 38, symbol: 'T' }), `0.${'7'.padStart(36, '0')} T (unverified)`);
  for (const decimals of [39, -1]) assert.equal(token({ decimals, symbol: 'T' }), `700 (raw units of ${TOKEN})`);
  assert.equal(token({ decimals: 0, symbol: 'A'.repeat(33) }), `700 ${'A'.repeat(32)}... (unverified)`);
  assert.equal(token({ decimals: 0, symbol: 'A'.repeat(32) }), `700 ${'A'.repeat(32)} (unverified)`);
  assert.equal(token({ decimals: 0 }), `700 ${TOKEN} (unverified)`);
  for (const symbol of ['', 'USD\u202eC', 'a\nb']) assert.match(reason(show(field(AMOUNT), {}, { tokens: { [TOKEN]: { decimals: 0, symbol } } })), /symbol/);
  const self = { ...AMOUNT, token: { self: true } };
  assert.equal(render(self), '700 (raw units)');
});

test('§4.2 one document applies, the first, and documents are never merged', () => {
  const first = { wasm_hashes: [WASM], functions: { f: { intent: 'First' } } };
  const second = { wasm_hashes: [WASM], functions: { f: { intent: 'Second' }, g: { intent: 'G' } } };
  const ctx = context({}, { descriptors: [first, second] });
  assert.equal(shown(display(ctx, call())).intent, 'First');
  assert.equal(reason(display(ctx, { ...call(), function_name: 'g' })), 'no descriptor for this function');
  assert.equal(reason(display(ctx, { ...call(), function_name: 'toString' })), 'no descriptor for this function');
});

test('§6 raw labels are spec names for a call, and never for an authorization', () => {
  const ctx = context({}, { descriptors: [] });
  assert.equal(display(ctx, call()).raw[0].label, 'addr');
  assert.equal(display(ctx, call(), { authorizer: G }).raw[0].label, 'arg 0');
  assert.equal(display(ctx, { ...call(), args: [{ u32: 1 }] }).raw[0].label, 'arg 0');
  // Two functions with that name: neither set of names can be trusted.
  assert.equal(display(ctx, { ...call(), function_name: 'twice', args: [{ u32: 1 }] }).raw[0].label, 'arg 0');
});

// ---------- §5.2 ----------

const AUTH = { intent: 'Do', auth: ['addr'] };
const node = (values?: Record<string, Json>, below: Json[] = []) => ({ function: { contract_fn: call(values) }, sub_invocations: below });
const bound = { address: G, nonce: '1', signature_expiration_ledger: 9, signature: 'void' };
const entry = (credentials: Json, root = node()) => ({ credentials, root_invocation: root });

test('§5.2 a node is described only if its auth address is the authorizer', () => {
  const ctx = context(AUTH);
  const isShown = (credentials: Json, root?: Json, source?: string, standalone = false) =>
    authEntry(ctx, entry(credentials, root), source, standalone).tree.display.described;
  assert.equal(isShown('source_account', undefined, G), true);
  assert.equal(isShown('source_account', undefined, OTHER), false);
  assert.equal(isShown('source_account'), false);
  assert.equal(isShown({ address_v2: bound }), true);
  assert.equal(isShown({ address_v2: { ...bound, address: OTHER } }), false);
  assert.equal(isShown({ address: bound }), true);
  assert.equal(isShown({ address: bound }, undefined, undefined, true), false);
  assert.equal(isShown({ something_new: {} }), false);
  assert.equal(authEntry(ctx, entry({ address_v2: bound }), undefined, false).credentials.signature_expiration_ledger, 9);
  // Without an auth path there is nothing to compare.
  assert.equal(authEntry(context({ intent: 'Do' }), entry('source_account'), G, false).tree.display.described, false);
});

test('§5.2 legacy credentials hide everything under a root that is not described', () => {
  const below = node();
  const inner = (address: string) => authEntry(context(AUTH), entry({ address: bound }, node({ addr: { address } }, [below])), undefined, false).tree.sub_invocations![0].display.described;
  assert.equal(inner(G), true);
  assert.equal(inner(OTHER), false);
});

test('§5.2 a single authorization is compared with the address inside it', () => {
  const preimage = (address: string) => ({ soroban_authorization_with_address: { address, signature_expiration_ledger: 9, invocation: node({}, [node({ addr: { address: OTHER } })]) } });
  const mine = preimageEntry(context(AUTH), preimage(G));
  assert.equal(mine.tree.display.described, true);
  assert.equal(mine.tree.sub_invocations![0].display.described, false);
  assert.equal(preimageEntry(context(AUTH), preimage(OTHER)).tree.display.described, false);
  assert.throws(() => preimageEntry(context(AUTH), {}), /not a Soroban/);
});

test('an upload shows its size, and a creation what it creates', () => {
  const upload = operation(context({}), { host: { upload_contract_wasm: 'ab'.repeat(10) }, auth: [] }).invocation;
  assert.equal(upload.raw[0].value, '10 bytes of Wasm');
  assert.equal(upload.contract, undefined);
  const created = operation(context({}), { host: { create_contract: { salt: 'x' } }, auth: [] }).invocation;
  assert.equal(created.raw[0].value, '{"salt":"x"}');
});

// ---------- §1 ----------

test('§1 a descriptor document with any defect is refused', () => {
  const good = { version: 1, wasm_hashes: [WASM], functions: {} };
  assert.deepEqual(parseDescriptor(JSON.stringify(good)), good);
  const bad: Json[] = [
    null,
    { ...good, version: 2 },
    { ...good, version: '1' },
    { ...good, wasm_hashes: [] },
    { ...good, wasm_hashes: WASM },
    { ...good, wasm_hashes: ['ab'] },
    { ...good, wasm_hashes: ['AB'.repeat(32)] },
    { ...good, functions: [] },
    { ...good, functions: null },
    { ...good, functions: 'x' },
  ];
  for (const d of bad) assert.throws(() => parseDescriptor(JSON.stringify(d)), Error, JSON.stringify(d));
  const text = (functions: string) => `{"version":1,"wasm_hashes":["${WASM}"],"functions":${functions}}`;
  assert.throws(() => parseDescriptor(text('{"a":1,"a":2}')), /duplicate key/);
  assert.throws(() => parseDescriptor(text('{"a":1,"\\u0061":2}')), /duplicate key/);
  assert.throws(() => parseDescriptor(text('{"x":[{"b":1,"c":[],"b":2}]}')), /duplicate key/);
  parseDescriptor(text('{"a":{"b":1},"c":{"b":["b","b"]}}'));
});
