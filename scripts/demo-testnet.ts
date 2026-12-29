// TESTNET ONLY. Creates test accounts, gets test tokens and sends the transactions used in the demo.
// Keys are stored in .keys.json (gitignored). Safe to run again. Usage: npm run demo
import fs from 'node:fs';
import {
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

const NETWORK = Networks.TESTNET;
const RPC_URL = process.env.RPC_URL ?? 'https://soroban-testnet.stellar.org';
const server = new rpc.Server(RPC_URL, { timeout: 30_000, allowHttp: RPC_URL.startsWith('http://') });
const FRIENDBOT = 'https://friendbot.stellar.org';
// Circle's testnet USDC issuer, as published in Circle's developer docs.
const CIRCLE_USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');

const at = (file: string) => new URL(`../${file}`, import.meta.url);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function loadKeys() {
  const stored = fs.existsSync(at('.keys.json')) ? JSON.parse(fs.readFileSync(at('.keys.json'), 'utf8')) : {};
  for (const name of ['alice', 'bob', 'impostor']) {
    if (stored[name]) continue;
    const pair = Keypair.random();
    stored[name] = { public: pair.publicKey(), secret: pair.secret() };
  }
  fs.writeFileSync(at('.keys.json'), JSON.stringify(stored, null, 2), { mode: 0o600 });
  const pair = (name: string) => Keypair.fromSecret(stored[name].secret);
  return { alice: pair('alice'), bob: pair('bob'), impostor: pair('impostor') };
}

async function exists(address: string) {
  return server.getAccount(address).then(
    () => true,
    (error: Error) => {
      if (/not found/i.test(error.message)) return false;
      throw new Error(`Could not ask ${RPC_URL} for an account: ${error.message}`);
    },
  );
}

async function fund(name: string, address: string) {
  if (await exists(address)) return console.log(`  ${name}: already on testnet`);
  const response = await fetch(`${FRIENDBOT}?addr=${address}`);
  if (!response.ok) throw new Error(`Friendbot answered ${response.status}. Wait a minute and run again.`);
  for (let i = 0; i < 20; i++) {
    if (await exists(address)) return console.log(`  ${name}: funded with test XLM`);
    await sleep(1000);
  }
  throw new Error(`${name}: account did not appear after Friendbot`);
}

async function send(signer: Keypair, operation: ReturnType<typeof Operation.payment>, soroban = false) {
  const account = await server.getAccount(signer.publicKey());
  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  if (soroban) tx = await server.prepareTransaction(tx);
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== 'PENDING') throw new Error(`the node did not accept it (${sent.status}) ${JSON.stringify(sent.errorResult?.toJson() ?? '')}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 70, sleepStrategy: () => 1000 });
  if (done.status !== 'SUCCESS') throw new Error(`${sent.hash} ended as ${done.status}`);
  return sent.hash;
}

/** Token balance read by simulation: costs nothing. */
async function balance(token: string, holder: Keypair) {
  const account = await server.getAccount(holder.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(new Contract(token).call('balance', nativeToScVal(holder.publicKey(), { type: 'address' })))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result) return 0n;
  return BigInt(scValToNative(sim.result.retval));
}

/** A "W" address: a contract address plus a 64-bit id. */
function muxedContract(contract: string, id: bigint) {
  const bytes = Buffer.alloc(40);
  bytes.set(StrKey.decodeContract(contract), 0);
  bytes.writeBigUInt64BE(id, 32);
  return StrKey.encodeMuxedContract(bytes);
}

const { alice, bob, impostor } = loadKeys();
const fakeUsdc = new Asset('USDC', impostor.publicKey());
const XLM = Asset.native().contractId(NETWORK);
const FAKE = fakeUsdc.contractId(NETWORK);
const REAL = CIRCLE_USDC.contractId(NETWORK);

console.log('1) Accounts and test XLM');
await fund('alice', alice.publicKey());
await fund('bob', bob.publicKey());
await fund('impostor', impostor.publicKey());

console.log('2) Trustlines and fake USDC');
for (const holder of [alice, bob]) {
  await send(holder, Operation.changeTrust({ asset: CIRCLE_USDC }));
  await send(holder, Operation.changeTrust({ asset: fakeUsdc }));
}
await send(impostor, Operation.payment({ destination: alice.publicKey(), asset: fakeUsdc, amount: '500' }));
try {
  await send(impostor, Operation.createStellarAssetContract({ asset: fakeUsdc }), true);
} catch (error) {
  if (!/ExistingValue|already exists/i.test((error as Error).message)) throw error;
  console.log('  fake USDC contract: already deployed');
}

console.log('3) Demo transactions');
const address = (value: string) => nativeToScVal(value, { type: 'address' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const [from, to] = [address(alice.publicKey()), address(bob.publicKey())];
const expiration = (await server.getLatestLedger()).sequence + 17_280; // about one day

const demo: [string, string, string, ReturnType<typeof nativeToScVal>[]][] = [
  ['send 1 XLM', XLM, 'transfer', [from, to, i128(10_000_000n)]],
  ['allow bob to spend 1000 XLM', XLM, 'approve', [from, to, i128(10_000_000_000n), nativeToScVal(expiration, { type: 'u32' })]],
  ['send 100 fake USDC', FAKE, 'transfer', [from, to, i128(1_000_000_000n)]],
  ['send 0.1 XLM to a W address', XLM, 'transfer', [from, address(muxedContract(FAKE, 42n)), i128(1_000_000n)]],
];
const hasRealUsdc = (await balance(REAL, alice)) >= 10_000_000n;
if (hasRealUsdc) demo.push(['send 1 Circle USDC', REAL, 'transfer', [from, to, i128(10_000_000n)]]);

const results: { title: string; hash?: string; link?: string; error?: string }[] = [];
for (const [title, contract, method, args] of demo) {
  try {
    const hash = await send(alice, new Contract(contract).call(method, ...args), true);
    results.push({ title, hash, link: `https://stellar.expert/explorer/testnet/tx/${hash}` });
    console.log(`  OK    ${title}\n        ${hash}`);
  } catch (error) {
    results.push({ title, error: (error as Error).message.slice(0, 300) });
    console.log(`  FAIL  ${title}\n        ${(error as Error).message.slice(0, 300)}`);
  }
}

fs.mkdirSync(at('out'), { recursive: true });
const accounts = { alice: alice.publicKey(), bob: bob.publicKey(), impostor: impostor.publicKey() };
fs.writeFileSync(at('out/demo.json'), JSON.stringify({ network: 'testnet', accounts, results }, null, 2));
console.log(`\nSaved to out/demo.json\nalice: ${alice.publicKey()}`);
if (!hasRealUsdc) {
  console.log('Optional: get test USDC for alice at https://faucet.circle.com (Stellar Testnet) and run again.');
}
process.exitCode = results.some((r) => r.error) ? 1 : 0;
