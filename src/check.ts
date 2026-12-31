// Ours, not part of the draft: does what a description shows cover what left the accounts that authorized it?
// It compares amounts, not words. A label that says "receive" over the right amount that is paid passes.
import { Asset } from '@stellar/stellar-sdk';
import type { Amount, Json } from './core.ts';
import type { Explanation } from './network.ts';
import { underlying, type AuthNode } from './transaction.ts';

export type Result = 'MATCHES' | 'HIDDEN_OUTFLOW' | 'AMOUNT_MISMATCH' | 'NOT_DESCRIBED' | 'UNCLEAR';
export type Report = {
  result: Result;
  reason: string;
  /** What the description of the call shows. */
  shown: Amount[];
  /** What left the accounts that authorized the transaction, by token. */
  left: Amount[];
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
 * `events` are the contract events of the transaction in XDR-JSON form, or undefined if they could not be read.
 * Only the description of the called function is judged: the transfers listed under its authorization are
 * described by the token itself, and would hide what the descriptor leaves out.
 */
export function check(explanation: Explanation, events: Json[] | undefined, network: string): Report {
  const call = explanation.operations[0]?.invocation;
  const shown = (call?.described && call.amounts) || [];
  const { left, doubts } = read(events ?? [], authorizers(explanation), network);
  const report = (result: Result, reason: string): Report => ({
    result,
    reason,
    shown,
    left: [...left].map(([token, value]) => ({ token, value: String(value) })),
  });

  if (explanation.outcome !== 'succeeded') return report('UNCLEAR', 'the transaction did not succeed, or its result is unknown');
  if (!call?.described) return report('NOT_DESCRIBED', call?.not_described ?? 'there is no contract call');
  if (!events) return report('UNCLEAR', 'the events of the transaction could not be read');

  // The largest amount shown for a token, so that two shown amounts never add up to excuse a larger one.
  const most = new Map<string, bigint>();
  for (const { token, value } of shown) if (BigInt(value) > (most.get(token) ?? -1n)) most.set(token, BigInt(value));
  for (const [token, value] of left) {
    if (!most.has(token)) return report('HIDDEN_OUTFLOW', `${value} of ${token} left, and the description shows no amount of it`);
  }
  for (const [token, value] of left) {
    if (value > most.get(token)!) return report('AMOUNT_MISMATCH', `${value} of ${token} left, and the description shows ${most.get(token)}`);
  }
  if (doubts.length) return report('UNCLEAR', doubts.join('; '));
  return report('MATCHES', 'everything that left is covered by a shown amount');
}
