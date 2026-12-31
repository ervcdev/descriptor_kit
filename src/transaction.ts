// §5.1 and §5.2: a whole transaction, or a single authorization entry.
import { StrKey, xdr } from '@stellar/stellar-sdk';
import { display, scale, type Call, type Context, type Display, type Json, type NotDescribed } from './core.ts';

export type Credentials = { kind: string; address?: string; signature_expiration_ledger?: number; note?: string; delegates?: string[] };
export type AuthNode = { display: Display; sub_invocations?: AuthNode[] };
/** `same_call`: the root is exactly the call of the operation, compared as XDR and not as shown text. */
export type AuthView = { credentials: Credentials; tree: AuthNode; same_call?: boolean };
export type OperationView = { invocation: Display; auth?: AuthView[] };
/** A host function: a contract call, or a creation or upload, which the draft does not describe. */
export type InvokeOperation = { host: Json; auth: Json[]; source?: string };

const LEGACY_PREIMAGE = 'legacy preimage (ENVELOPE_TYPE_SOROBAN_AUTHORIZATION): it contains no address';

/** A muxed account counts as its underlying account. */
export function underlying(address: string): string {
  if (!address.startsWith('M')) return address;
  return StrKey.encodeEd25519PublicKey(StrKey.decodeMed25519PublicKey(address).subarray(0, 32));
}

/** A creation or an upload: §5.1 leaves it out, but what it authorizes is still shown. */
function creation(host: Json): NotDescribed {
  const kind = Object.keys(host)[0];
  const code = host.upload_contract_wasm;
  const value = typeof code === 'string' ? `${code.length / 2} bytes of Wasm` : JSON.stringify(host[kind]);
  return {
    described: false,
    function: kind.replace(/_host_fn$/, '').replaceAll('_', ' '),
    raw: [{ label: kind, value }],
    not_described: 'creating or uploading a contract is outside this version of the draft',
  };
}

function tree(ctx: Context, node: Json, authorizer: string | undefined, refused: string | undefined): AuthNode {
  const call: Call | undefined = node.function.contract_fn;
  const shown = call
    ? display(ctx, call, { authorizer, refused })
    : creation(node.function);
  const below = node.sub_invocations.map((n: Json) => tree(ctx, n, authorizer, refused));
  return { display: shown, ...(below.length ? { sub_invocations: below } : {}) };
}

/** Everyone who may sign for the address (CAP-71), nested delegates included. */
const delegatesOf = (list: Json[] = []): string[] => list.flatMap((d) => [d.address, ...delegatesOf(d.nested_delegates)]);

/** `source` is the account behind source-account credentials; `standalone` means signAuthEntry. */
export function authEntry(ctx: Context, entry: Json, source: string | undefined, standalone: boolean): AuthView {
  const c = entry.credentials;
  const root = entry.root_invocation;
  const run = (credentials: Credentials, authorizer?: string, refused?: string): AuthView => ({
    credentials,
    tree: tree(ctx, root, authorizer, refused),
  });

  if (c === 'source_account') return run({ kind: 'source_account', address: source }, source, source ? undefined : 'no source account');

  const bound = c.address_v2 ?? c.address_with_delegates?.address_credentials;
  if (bound) {
    const kind = c.address_v2 ? 'address_v2' : 'address_with_delegates';
    const address = bound.address;
    const delegates = delegatesOf(c.address_with_delegates?.delegates);
    const credentials = { kind, address, signature_expiration_ledger: bound.signature_expiration_ledger };
    return run({ ...credentials, ...(delegates.length ? { delegates } : {}) }, address);
  }

  if (c.address) {
    const credentials = {
      kind: 'address (legacy)',
      address: c.address.address,
      signature_expiration_ledger: c.address.signature_expiration_ledger,
      note: 'the signature does not cover this address',
    };
    if (standalone) return run(credentials, undefined, LEGACY_PREIMAGE);
    // Legacy rule: nothing is described unless the root is.
    const rootCall = root.function.contract_fn;
    const rootShown = rootCall && display(ctx, rootCall, { authorizer: c.address.address });
    return run(credentials, c.address.address, rootShown?.described ? undefined : 'legacy credentials and the root is not described');
  }

  return run({ kind: Object.keys(c)[0] }, undefined, 'credential type not covered by this version');
}

/**
 * §5.2 "Signing a single entry": what SEP-43 `signAuthEntry` hands a wallet, a `HashIDPreimage`
 * in XDR-JSON form. There is no transaction around it, only the tree being authorized.
 */
export function preimageEntry(ctx: Context, preimage: Json): AuthView {
  const bound = preimage.soroban_authorization_with_address;
  if (bound) {
    const { address, signature_expiration_ledger } = bound;
    const credentials = { kind: 'preimage with address', address, signature_expiration_ledger };
    return { credentials, tree: tree(ctx, bound.invocation, address, undefined) };
  }
  const legacy = preimage.soroban_authorization;
  if (!legacy) throw new Error('not a Soroban authorization preimage');
  const credentials = {
    kind: 'preimage (legacy)',
    signature_expiration_ledger: legacy.signature_expiration_ledger,
    note: 'this signature is not tied to any address',
  };
  return { credentials, tree: tree(ctx, legacy.invocation, undefined, LEGACY_PREIMAGE) };
}

/** The XDR-JSON form of a base64 `HashIDPreimage` for a Soroban authorization, or undefined. */
export function parsePreimage(base64: string): Json | undefined {
  try {
    const json: Json = (xdr as any).HashIdPreimage.fromXdr(base64, 'base64').toJson();
    return json.soroban_authorization || json.soroban_authorization_with_address ? json : undefined;
  } catch {
    return undefined;
  }
}

export function operation(ctx: Context, { host, auth: entries, source }: InvokeOperation): OperationView {
  const call: Call | undefined = host.invoke_contract;
  const auth = entries.map((e) => {
    const same = call && JSON.stringify(e.root_invocation.function.contract_fn) === JSON.stringify(call);
    return { ...authEntry(ctx, e, source, false), ...(same ? { same_call: true } : {}) };
  });
  return { invocation: call ? display(ctx, call) : creation(host), ...(auth.length ? { auth } : {}) };
}

type Body = { tx: { source_account: string; operations: Json[]; ext: Json; fee: Json; memo: Json } };

const decode = (base64: string): Json => (xdr.TransactionEnvelope as any).fromXdr(base64, 'base64').toJson();

/** The transaction inside an envelope; for a fee bump, the inner one. */
function inner(base64: string): Body | undefined {
  const envelope = decode(base64);
  if (envelope.tx_v0) {
    const { source_account_ed25519: key, ...tx } = envelope.tx_v0.tx;
    return { tx: { ...tx, source_account: StrKey.encodeEd25519PublicKey(Uint8Array.from(key.match(/../g), (b: string) => parseInt(b, 16)) as any) } };
  }
  return envelope.tx_fee_bump ? envelope.tx_fee_bump.tx.inner_tx.tx : envelope.tx;
}

/** What surrounds the call. `others` are the operations that do not run a host function. */
export type Summary = { source: string; max_fee: string; fee_payer?: string; memo?: string; others: string[] };

export function summary(base64: string): Summary | undefined {
  const bump = decode(base64).tx_fee_bump?.tx;
  const tx = inner(base64)?.tx;
  if (!tx) return undefined;
  const { memo } = tx;
  return {
    source: tx.source_account,
    max_fee: `${scale(BigInt(bump?.fee ?? tx.fee), 7)} XLM`,
    ...(bump ? { fee_payer: bump.fee_source } : {}),
    ...(memo && memo !== 'none' ? { memo: JSON.stringify(memo) } : {}),
    others: tx.operations.filter((op) => !op.body?.invoke_host_function).map((op) => JSON.stringify(op)),
  };
}

/** Contract instances and Wasm code a Soroban transaction declares it will load. */
export function footprint(base64: string): { instances: string[]; code: string[] } {
  const declared = inner(base64)?.tx.ext?.v1?.resources.footprint;
  const keys: Json[] = declared ? [...declared.read_only, ...declared.read_write] : [];
  return {
    instances: keys.filter((k) => k.contract_data?.key === 'ledger_key_contract_instance').map((k) => k.contract_data.contract),
    code: keys.filter((k) => k.contract_code).map((k) => k.contract_code.hash),
  };
}

/** Host function operations inside a base64 TransactionEnvelope. */
export function parseEnvelope(base64: string): InvokeOperation[] {
  const v1 = inner(base64);
  if (!v1) return [];
  return v1.tx.operations.flatMap((op: Json) => {
    const invoke = op.body?.invoke_host_function;
    if (!invoke) return [];
    const host = invoke.host_function;
    const source = underlying(op.source_account ?? v1.tx.source_account);
    return [{ host, auth: invoke.auth, source }];
  });
}
