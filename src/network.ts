// Reads what the library needs from Stellar and turns a pasted XDR or a hash into an explanation.
// Rule: whatever cannot be resolved stays unresolved, so the library shows raw data instead of guessing.
// A transaction that already ran must be shown for the code that ran then, not the code there now.
import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  contract,
  hash,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { Context, Descriptor, Display, Json, Spec } from './core.ts';
import { specFromEntries } from './load.ts';
import {
  footprint,
  operation,
  parseEnvelope,
  parsePreimage,
  preimageEntry,
  summary,
  type AuthNode,
  type AuthView,
  type InvokeOperation,
  type OperationView,
  type Summary,
} from './transaction.ts';
import { warnings } from './warnings.ts';

/** Where to read from. Pass your own to use another node. */
export type Network = {
  passphrase: string;
  rpc: string;
  horizon: string;
  /** Sent to the RPC node only, for example an API key. */
  headers?: Record<string, string>;
  /** Milliseconds to wait for each answer, retries included. Default: 15 seconds. */
  timeout?: number;
};
export const NETWORKS = {
  testnet: {
    passphrase: Networks.TESTNET,
    rpc: 'https://soroban-testnet.stellar.org',
    horizon: 'https://horizon-testnet.stellar.org',
  },
  mainnet: {
    passphrase: Networks.PUBLIC,
    rpc: 'https://mainnet.sorobanrpc.com',
    horizon: 'https://horizon.stellar.org',
  },
} as const satisfies Record<string, Network>;
export type NetworkName = keyof typeof NETWORKS;
const resolve = (network: NetworkName | Network): Network => (typeof network === 'string' ? NETWORKS[network] : network);
const nameOf = (network: NetworkName | Network) => (typeof network === 'string' ? network : 'this network');

export type ErrorCode = 'empty' | 'not_xdr' | 'no_contract_call' | 'wrong_network' | 'not_found' | 'mismatch' | 'unreachable';
/** The only error `explain` throws for a bad input or an unreachable node. `code` is stable, the message is for people. */
export class ExplainError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'ExplainError';
    this.code = code;
  }
}

export type Transaction = { envelope: string; ledger: number; successful?: boolean };

/** Everything that comes from outside. Saved examples and tests provide their own. */
export type Reader = {
  /** The transaction with this hash if it already ran, or null. */
  transaction(hash: string): Promise<Transaction | null>;
  /** `ContractExecutable` in XDR-JSON form, and the ledger in which the instance entry last changed. */
  executable(id: string): Promise<{ executable: Json; modified?: number }>;
  /** CAP-85: the Wasm hash stored under the owner's executable tag. */
  taggedWasmHash(owner: string, tag: string): Promise<{ hash: string; modified?: number }>;
  spec(wasmHash: string): Promise<Spec>;
  /** What the contract answers, or undefined if it has no such function. It throws if it could not be asked. */
  getter(id: string, name: 'name' | 'symbol' | 'decimals'): Promise<unknown>;
};

const ATTEMPTS = 3;

/**
 * Tries again when no answer arrived at all: a timeout or a network error. What a node did answer is final.
 * All attempts share one time limit: each may use 60% of what is left, and the last one all of it.
 */
export async function retried<T>(timeout: number, lost: (error: any) => boolean, attempt: (limit: number) => Promise<T>): Promise<T> {
  const deadline = Date.now() + timeout;
  for (let n = 1; ; n++) {
    const left = deadline - Date.now();
    try {
      return await attempt(Math.ceil(n < ATTEMPTS ? left * 0.6 : left));
    } catch (error) {
      const rest = deadline - Date.now();
      if (n === ATTEMPTS || rest <= 1 || !lost(error)) throw error;
      await new Promise((done) => setTimeout(done, Math.min(250 * n, rest / 10)));
    }
  }
}

/** The SDK's own HTTP error without a response: the request or its answer got lost. */
const lostByRpc = (error: any) => error?.name === 'AxiosError' && !error.response;

export function rpcReader(network: NetworkName | Network): Reader {
  const { rpc: url, horizon, passphrase, headers, timeout = 15_000 } = resolve(network);
  const ask = <T>(call: (server: rpc.Server) => Promise<T>) =>
    retried(timeout, lostByRpc, (limit) => call(new rpc.Server(url, { timeout: limit, headers, allowHttp: url.startsWith('http://') })));

  async function contractData(key: xdr.LedgerKey): Promise<{ value: Json; modified?: number }> {
    const found = (await ask((server) => server.getLedgerEntries(key))).entries[0];
    if (!found) throw new Error('not found on the ledger');
    return { value: (found.val.toJson() as Json).contract_data.val, modified: found.lastModifiedLedgerSeq };
  }

  return {
    async transaction(hash) {
      // Reading the body is part of the attempt: a connection can also break halfway.
      const get = async (limit: number) => {
        const response = await fetch(`${horizon}/transactions/${hash}`, { signal: AbortSignal.timeout(limit) });
        return { status: response.status, ok: response.ok, body: await response.text() };
      };
      const response = await retried(timeout, () => true, get).catch(() => {
        throw new ExplainError('unreachable', 'Could not reach Horizon. Check your connection and try again.');
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new ExplainError('unreachable', `Horizon answered ${response.status}.`);
      const found = JSON.parse(response.body) as Json;
      return { envelope: found.envelope_xdr, ledger: found.ledger, successful: found.successful };
    },
    async executable(id) {
      const { value, modified } = await contractData(new Contract(id).getFootprint());
      return { executable: value.contract_instance.executable, modified };
    },
    async taggedWasmHash(owner, tag) {
      const key = { contract_data: { contract: owner, key: { executable_tag: tag }, durability: 'persistent' } };
      const { value, modified } = await contractData((xdr.LedgerKey as any).fromJson(key));
      if (typeof value.bytes !== 'string' || value.bytes.length !== 64) {
        throw new Error('the executable tag does not hold a 32-byte hash');
      }
      return { hash: value.bytes, modified };
    },
    async spec(wasmHash) {
      const wasm = await ask((server) => server.getContractWasmByHash(wasmHash, 'hex'));
      if (hex(hash(wasm as any)) !== wasmHash) throw new Error('the node returned different code than requested');
      return specFromEntries(contract.Spec.fromWasm(wasm).entries.map((entry: any) => entry.toJson()));
    },
    async getter(id, name) {
      // Simulation only: nothing is signed or sent, so a throwaway source account is enough.
      const source = new Account(Keypair.random().publicKey(), '0');
      const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: passphrase })
        .addOperation(new Contract(id).call(name))
        .setTimeout(30)
        .build();
      const simulation = await ask((server) => server.simulateTransaction(tx));
      if (rpc.Api.isSimulationError(simulation) || !simulation.result) return undefined;
      return scValToNative(simulation.result.retval);
    },
  };
}

/** Every contract that is called or authorized. Addresses inside the arguments are not looked up. */
function calledIn(value: Json, found = new Set<string>()): Set<string> {
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'contract_address' && typeof item === 'string') found.add(item);
      else calledIn(item, found);
    }
  }
  return found;
}

/** Whoever wrote the transaction chooses how many contracts it names, so the lookups have a limit. */
const MAX_CONTRACTS = 40;

const UNCONFIRMED = 'this transaction already ran and the contract entry changed since, so the code that ran cannot be confirmed';

/** `ran` is set for a transaction that already ran; its footprint helps to tell which code it used. */
export type Ran = Transaction & { instances: string[]; code: string[] };

/**
 * §4.1 for a transaction that already ran, when the contract's entry changed afterwards: a successful
 * transaction declared the code it loaded. With one code entry, and no other contract in it that
 * could own that code (Stellar Asset Contracts have none), that entry is what this contract ran.
 */
async function codeThatRan(reader: Reader, id: string, ran: Ran): Promise<string | undefined> {
  if (!ran.successful || ran.code.length !== 1 || !ran.instances.includes(id) || ran.instances.length > MAX_CONTRACTS) return undefined;
  for (const other of ran.instances) {
    if (other === id) continue;
    const found = await reader.executable(other).catch(() => undefined);
    if (found?.executable !== 'stellar_asset') return undefined;
  }
  return ran.code[0];
}

/** Reads the ledger for one explanation. It never throws: what fails is listed in `problems` and shown raw. */
class Lookup {
  problems: string[] = [];
  context: Context;
  private asked = new Set<string>();
  private specs = new Map<string, Promise<Spec>>();
  private reader: Reader;
  private ran?: Ran;

  constructor(reader: Reader, passphrase: string, options: Options, ran?: Ran) {
    this.reader = reader;
    this.ran = ran;
    const tokens = Object.fromEntries(Object.entries(options.tokens ?? {}).map(([id, meta]) => [id, { ...meta, source: 'curated' }]));
    this.context = { network: passphrase, contracts: {}, specs: {}, tokens, descriptors: options.descriptors ?? [], unresolved: {}, wanted: new Set() };
  }

  /** `asToken`: the contract gives the unit of an amount, so its symbol and decimals are needed too. */
  async read(ids: Iterable<string>, asToken = false) {
    const all = [...ids];
    const left = Math.max(0, MAX_CONTRACTS - this.asked.size);
    const fresh = all.filter((id) => !this.asked.has(id));
    if (fresh.length > left) this.problems.push(`this transaction names more than ${MAX_CONTRACTS} contracts, so some were not looked up`);
    const allowed = new Set([...all.filter((id) => this.asked.has(id)), ...fresh.slice(0, left)]);
    for (const id of allowed) this.asked.add(id);
    await Promise.all(
      [...allowed].map(async (id) => {
        try {
          await this.one(id, asToken);
        } catch (error) {
          this.problems.push(`${id}: ${(error as Error).message}`);
        }
      }),
    );
  }

  private unchanged(modified?: number) {
    return !this.ran || (modified !== undefined && modified < this.ran.ledger);
  }

  private async one(id: string, asToken: boolean) {
    const { context, reader } = this;
    const { executable, modified } = await reader.executable(id);
    if (executable === 'stellar_asset') {
      // A SAC never changes what it is, so this also holds for the past.
      // The name is only a claim: the library checks that this asset really hashes to this address.
      const name = await reader.getter(id, 'name');
      context.contracts[id] = { kind: 'stellar_asset', ...(typeof name === 'string' ? { asset: name } : {}) };
      return;
    }
    const ref = executable.external_ref;
    const tagged = ref ? await reader.taggedWasmHash(ref.executable_owner, ref.tag) : undefined;
    let wasm: string | undefined = tagged ? tagged.hash : executable.wasm;
    const changed = !this.unchanged(modified) || (tagged !== undefined && !this.unchanged(tagged.modified));
    if (changed) wasm = await codeThatRan(reader, id, this.ran!);

    // If the contract changed since, its decimals may have been others: the amount stays unscaled.
    if (asToken && !changed) await this.token(id);
    if (wasm && context.descriptors.some((d) => d.wasm_hashes.includes(wasm))) {
      if (!this.specs.has(wasm)) this.specs.set(wasm, reader.spec(wasm));
      context.specs[wasm] = await this.specs.get(wasm)!;
    }
    if (wasm) context.contracts[id] = { kind: 'wasm', wasm_hash: wasm };
    else context.unresolved![id] = UNCONFIRMED;
  }

  /** What the token says about itself. With a curated entry it only serves to detect a disagreement (§3.1). */
  private async token(id: string) {
    const ask = (name: 'decimals' | 'symbol') =>
      this.reader.getter(id, name).catch((error: Error) => {
        this.problems.push(`${id}: could not read ${name} (${error.message})`);
        return undefined;
      });
    const [decimals, symbol] = await Promise.all([ask('decimals'), ask('symbol')]);
    const curated = this.context.tokens[id];
    if (curated) {
      if (typeof decimals === 'number') this.context.tokens[id] = { ...curated, second_source_decimals: decimals };
    } else if (decimals !== undefined || symbol !== undefined) {
      this.context.tokens[id] = { decimals: decimals as number, symbol: symbol as string, source: 'contract' };
    }
  }

  /** Renders, reads the tokens that the amounts turned out to need, and renders again. */
  async render<T>(called: Json, show: (context: Context) => T): Promise<T> {
    await this.read(calledIn(called));
    const first = show(this.context);
    const wanted = [...this.context.wanted!];
    if (!wanted.length) return first;
    await this.read(wanted, true);
    return show(this.context);
  }
}

export type Options = {
  /** Made with `parseDescriptor`. If two cover the same code, the first one is used. */
  descriptors?: Descriptor[];
  /** Tokens you trust, by contract ID. They are not marked as unverified. */
  tokens?: Record<string, { symbol: string; decimals: number }>;
  /** Replaces the network, for tests or your own indexer. */
  reader?: Reader;
};

export type Explanation = {
  operations: OperationView[];
  /** What deserves attention, in one list: failed, hidden or lookalike things. Also in English. */
  warnings: string[];
  /** Set instead of operations when the input is one authorization to sign (signAuthEntry). */
  authorization?: AuthView;
  /** How many signatures the envelope carries. They are not checked. */
  signatures: number;
  /** Fees, payer, memo and other operations. Absent for a single authorization. */
  summary?: Summary;
  /** `unknown`: Horizon could not be asked. `ran`: it ran, but the result was not reported. */
  outcome?: 'succeeded' | 'failed' | 'ran' | 'not_found' | 'unknown';
  /** Set when the transaction already ran. */
  ledger?: number;
  problems: string[];
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Every display of an explanation, in the order it is read. */
function displays(operations: OperationView[], authorization?: AuthView): Display[] {
  const inTree = (node: AuthNode): Display[] => [node.display, ...(node.sub_invocations ?? []).flatMap(inTree)];
  return [...operations.flatMap((o) => [o.invocation, ...(o.auth ?? []).flatMap((a) => inTree(a.tree))]), ...(authorization ? inTree(authorization.tree) : [])];
}

/**
 * Explains what is about to be signed, or what a sent transaction did.
 *
 * `input` is a base64 TransactionEnvelope (signed or not), a base64 HashIDPreimage of a Soroban
 * authorization (what `signAuthEntry` hands a wallet), or a 64-character transaction hash.
 */
export async function explain(input: string, network: NetworkName | Network, options: Options = {}): Promise<Explanation> {
  const text = input.replace(/\s+/g, '');
  if (!text) throw new ExplainError('empty', 'Paste a transaction (XDR) or a transaction hash.');
  const { passphrase } = resolve(network);
  const reader = options.reader ?? rpcReader(network);
  const warn = (operations: OperationView[], authorization?: AuthView) => [
    ...new Set(displays(operations, authorization).flatMap((shown) => warnings(shown, passphrase))),
  ];

  const preimage = parsePreimage(text);
  if (preimage) {
    const body = preimage.soroban_authorization_with_address ?? preimage.soroban_authorization;
    if (body.network_id !== hex(hash(new TextEncoder().encode(passphrase) as any))) {
      throw new ExplainError('wrong_network', `This authorization is not for ${nameOf(network)}. Choose the network it was made for.`);
    }
    const lookup = new Lookup(reader, passphrase, options);
    const authorization = await lookup.render(preimage, (context) => preimageEntry(context, preimage));
    return { operations: [], authorization, warnings: warn([], authorization), signatures: 0, problems: lookup.problems };
  }

  let found: Transaction | null = null;
  let envelope = text;
  if (/^[0-9a-f]{64}$/i.test(text)) {
    found = await reader.transaction(text.toLowerCase());
    if (!found) throw new ExplainError('not_found', `There is no transaction with this hash on ${nameOf(network)}.`);
    envelope = found.envelope;
  }

  let ops: InvokeOperation[];
  let signatures: number;
  let id: string;
  let innerId: string | undefined;
  try {
    ops = parseEnvelope(envelope);
    const parsed = TransactionBuilder.fromXDR(envelope, passphrase);
    signatures = parsed.signatures.length;
    id = hex(parsed.hash());
    if ('innerTransaction' in parsed) {
      innerId = hex(parsed.innerTransaction.hash());
      signatures += parsed.innerTransaction.signatures.length;
    }
  } catch {
    throw new ExplainError('not_xdr', 'This is not a transaction envelope in base64 XDR.');
  }
  if (found && ![id, innerId].includes(text.toLowerCase())) {
    throw new ExplainError('mismatch', 'Horizon returned a different transaction than the one asked for, so it is not shown.');
  }
  if (!ops.length) throw new ExplainError('no_contract_call', 'This transaction does not call any contract.');

  // A pasted XDR may have run already, signed or not: ask by its hash.
  const problems: string[] = [];
  let outcome: Explanation['outcome'] = 'not_found';
  if (!found) {
    found = await reader.transaction(id).catch(() => {
      outcome = 'unknown';
      problems.push('Could not check whether this transaction already ran, so it is read against the ledger as it is now.');
      return null;
    });
  }
  if (found) outcome = found.successful === true ? 'succeeded' : found.successful === false ? 'failed' : 'ran';
  const ran = found ? { ...found, ...footprint(envelope) } : undefined;

  const lookup = new Lookup(reader, passphrase, options, ran);
  const around = summary(envelope)!;
  const several = ops.length + around.others.length > 1;
  // Stellar only accepts a contract call alone in its transaction, so this one is not what it seems.
  if (several) lookup.context.refused = 'the transaction has more than one operation, which Stellar does not accept for contract calls';
  const operations = await lookup.render(ops, (context) => ops.map((op) => operation(context, op)));
  return {
    operations,
    warnings: [
      ...(outcome === 'failed' ? ['This transaction failed. What it describes did not happen.'] : []),
      ...(several ? ['This transaction has other operations besides one contract call. Do not sign it unless you understand all of them.'] : []),
      ...warn(operations),
    ],
    signatures,
    summary: around,
    outcome,
    ...(found ? { ledger: found.ledger } : {}),
    problems: [...problems, ...lookup.problems],
  };
}
