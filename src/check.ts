// Ours, not part of the draft: does what a description shows cover what left the accounts that authorized it?
// It compares amounts, not words. A label that says "receive" over the right amount that is paid passes.
import { Asset } from '@stellar/stellar-sdk';
import type { Amount, Json } from './core.ts';
import type { Explanation } from './network.ts';
import { underlying, type AuthNode } from './transaction.ts';

export type Result = 'MATCHES' | 'HIDDEN_OUTFLOW' | 'AMOUNT_MISMATCH' | 'NOT_DESCRIBED' | 'UNCLEAR';
/** Where a wallet following the draft shows a payment. Only `nowhere` is hidden from all of them. */
export type Level = 'summary' | 'authorization tree only' | 'nowhere';
export type Outflow = Amount & { level: Level };
export type Report = {
  result: Result;
  reason: string;
  /** What the description of the call shows. */
  shown: Amount[];
  /** What left the accounts that authorized the transaction, by token. */
  left: Outflow[];
};

/** `asset` is what the last topic of a Stellar asset event says; only the asset's own contract may say it. */
const ASSET = /^(native|[A-Za-z0-9]{1,12}:G[A-Z2-7]{55})$/;

function isThatAsset(claim: string, emitter: string, network: string): boolean {
  const [code, issuer] = claim.split(':');
  try {
    return (claim === 'native' ? Asset.native() : new Asset(code, issuer)).contractId(network) === emitter;
  } catch {
    return false;
  }
}

/** Token events read from XDR-JSON `ContractEvent`s: what each account gave, and what makes that doubtful. */
function read(events: Json[], accounts: Set<string>, network: string) {
  const left = new Map<string, bigint>();
  const doubts = new Set<string>();
  for (const event of events) {
    const { topics, data } = event.body.v0;
    const kind = topics[0]?.symbol;
    if (!['transfer', 'burn', 'clawback', 'approve'].includes(kind)) continue;
    const token: string = event.contract_id;
    const addresses: string[] = topics.slice(1).flatMap((t: Json) => (typeof t.address === 'string' ? [t.address] : []));
    // Older tokens put the admin before the account in a clawback.
    const from = kind === 'clawback' ? addresses.at(-1) : addresses[0];
    const claim = topics.at(-1)?.string;
    if (typeof claim === 'string' && ASSET.test(claim) && !isThatAsset(claim, token, network)) {
      // Not counted: it is not that asset moving. But a transaction that forges this is not to be trusted.
      if (from && accounts.has(from)) doubts.add(`${token} emitted an event as ${claim} and is not that asset`);
      continue;
    }
    if (kind === 'approve') {
      if (from && accounts.has(from)) doubts.add(`an allowance on ${token} was granted: nothing has left yet, but it can`);
      continue;
    }
    const amount = data?.i128 ?? data?.map?.find((entry: Json) => entry.key.symbol === 'amount')?.val.i128;
    if (!from || amount === undefined) {
      doubts.add(`a ${kind} event of ${token} could not be read`);
      continue;
    }
    if (!accounts.has(from) || (kind === 'transfer' && addresses[1] === from)) continue;
    left.set(token, (left.get(token) ?? 0n) + BigInt(amount));
  }
  return { left, doubts: [...doubts] };
}

/** Everyone who authorized: the source of the transaction and the address of every entry. */
function authorizers({ operations, summary }: Explanation): Set<string> {
  const found = operations.flatMap((op) => (op.auth ?? []).map((entry) => entry.credentials.address));
  return new Set([summary?.source, ...found].flatMap((a) => (a ? [underlying(a)] : [])));
}

/**
 * What the authorization entries let each token take from those accounts: the transfers and burns listed
 * there. They are read from the raw arguments, which a wallet shows whether or not they are described.
 */
function authorized({ operations }: Explanation, accounts: Set<string>) {
  const total = new Map<string, bigint>();
  const walk = ({ display, sub_invocations }: AuthNode) => {
    const { contract, raw } = display;
    if (contract && (display.function === 'transfer' || display.function === 'burn') && raw.length > 1) {
      const [from, amount] = [raw[0].value, raw.at(-1)!.value];
      if (accounts.has(from) && /^\d+$/.test(amount)) total.set(contract, (total.get(contract) ?? 0n) + BigInt(amount));
    }
    sub_invocations?.forEach(walk);
  };
  for (const op of operations) for (const entry of op.auth ?? []) walk(entry.tree);
  return total;
}

const WHERE: Record<Level, string> = {
  summary: '',
  'authorization tree only': "the descriptor's summary omits this payment; it is visible only in the authorization tree",
  nowhere: 'this payment is shown in full nowhere, neither in the summary nor in the authorization tree',
};

/**
 * `events` are the contract events of the transaction in XDR-JSON form, or undefined if they could not be read.
 * Only the description of the called function is judged: the transfers listed under its authorization are
 * described by the token itself, and would hide what the descriptor leaves out.
 */
export function check(explanation: Explanation, events: Json[] | undefined, network: string): Report {
  const call = explanation.operations[0]?.invocation;
  const shown = (call?.described && call.amounts) || [];
  const accounts = authorizers(explanation);
  const { left, doubts } = read(events ?? [], accounts, network);
  // The largest amount shown for a token, so that two shown amounts never add up to excuse a larger one.
  const most = new Map<string, bigint>();
  for (const { token, value } of shown) if (BigInt(value) > (most.get(token) ?? -1n)) most.set(token, BigInt(value));
  const tree = authorized(explanation, accounts);
  const outflows: Outflow[] = [...left].map(([token, value]) => {
    const level = value <= (most.get(token) ?? -1n) ? 'summary' : value <= (tree.get(token) ?? -1n) ? 'authorization tree only' : 'nowhere';
    return { token, value: String(value), level };
  });
  const report = (result: Result, reason: string): Report => ({ result, reason, shown, left: outflows });

  if (explanation.outcome !== 'succeeded') return report('UNCLEAR', 'the transaction did not succeed, or its result is unknown');
  if (!call?.described) return report('NOT_DESCRIBED', call?.not_described ?? 'there is no contract call');
  if (!events) return report('UNCLEAR', 'the events of the transaction could not be read');

  // The one hidden from every wallet is named first.
  const missing = outflows.filter((o) => o.level !== 'summary').sort((a, b) => Number(b.level === 'nowhere') - Number(a.level === 'nowhere'));
  const unshown = missing.find((o) => !most.has(o.token));
  if (unshown) return report('HIDDEN_OUTFLOW', `${unshown.value} of ${unshown.token} left; ${WHERE[unshown.level]}`);
  if (missing.length) {
    const { token, value, level } = missing[0];
    return report('AMOUNT_MISMATCH', `${value} of ${token} left, and the summary shows ${most.get(token)}; ${WHERE[level]}`);
  }
  if (doubts.length) return report('UNCLEAR', doubts.join('; '));
  return report('MATCHES', 'everything that left is covered by a shown amount');
}
