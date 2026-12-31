// The saved report: what was read from the network, kept so that every verdict can be computed again.
import { check, type Report } from '../src/check.ts';
import type { Descriptor, Json, Spec } from '../src/core.ts';
import { explain, NETWORKS, type NetworkName, type Reader } from '../src/network.ts';

export type SavedTransaction = { hash: string; ledger: number; successful: boolean; envelope: string; events_source: string; events: Json[] };
/** Answers of the node, by question: `executable CA…`, `getter CA… symbol`, `spec <wasm hash>`. */
export type Answers = Record<string, Json>;
export type Verdict = Report & { hash: string; ledger: number; function: string; contract: string; intent?: string; fields: { label: string; value: string }[] };

const SPEC = (spec: Spec) => ({ functions: [...spec.functions], structs: [...spec.structs] });

/** A reader that keeps every answer in `answers`, so that a replay can give the same ones. */
export function recording(reader: Reader, answers: Answers): Reader {
  const keep = async <T>(question: string, ask: () => Promise<T>, save: (answer: T) => Json = (a) => a) => {
    const answer = await ask();
    answers[question] = save(answer) ?? null;
    return answer;
  };
  return {
    transaction: (hash) => reader.transaction(hash),
    executable: (id) => keep(`executable ${id}`, () => reader.executable(id)),
    taggedWasmHash: (owner, tag) => keep(`tag ${owner} ${tag}`, () => reader.taggedWasmHash(owner, tag)),
    spec: (hash) => keep(`spec ${hash}`, () => reader.spec(hash), SPEC),
    getter: (id, name) => keep(`getter ${id} ${name}`, () => reader.getter(id, name)),
  };
}

export function replaying(transaction: SavedTransaction, answers: Answers): Reader {
  const answer = (question: string) => {
    if (!(question in answers)) throw new Error(`the report does not hold: ${question}`);
    return answers[question];
  };
  return {
    transaction: async () => transaction,
    executable: async (id) => answer(`executable ${id}`),
    taggedWasmHash: async (owner, tag) => answer(`tag ${owner} ${tag}`),
    spec: async (hash) => {
      const spec = answer(`spec ${hash}`);
      return { functions: new Map(spec.functions), structs: new Map(spec.structs) } as Spec;
    },
    getter: async (id, name) => answer(`getter ${id} ${name}`) ?? undefined,
  };
}

/** One verdict. `explain` refuses an envelope whose hash is not the one asked for. */
export async function judge(transaction: SavedTransaction, answers: Answers, descriptor: Descriptor, network: NetworkName): Promise<Verdict> {
  const explanation = await explain(transaction.hash, network, { descriptors: [descriptor], reader: replaying(transaction, answers) });
  if (explanation.problems.length) throw new Error(explanation.problems.join(' | '));
  const call = explanation.operations[0].invocation;
  return {
    hash: transaction.hash,
    ledger: transaction.ledger,
    function: call.function,
    contract: call.contract!,
    ...(call.described ? { intent: call.intent, fields: call.fields } : { fields: [] }),
    ...check(explanation, transaction.events, NETWORKS[network].passphrase),
  };
}
