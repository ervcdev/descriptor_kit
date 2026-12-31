// Contract Display Descriptors (draft, branch sep-contract-display-descriptors at 19e64bc).
// Implemented from the text of the draft. All values are in XDR-JSON form.
import { Asset, Networks } from '@stellar/stellar-sdk';

export type Json = any;
export type SpecType = string | Record<string, any>;
export type Spec = {
  functions: Map<string, { inputs: { name: string; type: SpecType }[] }[]>;
  structs: Map<string, { name: string; type: SpecType }[]>;
};
export type Descriptor = { wasm_hashes: string[]; functions: Record<string, Json> };
export type Contract = { kind: 'wasm' | 'stellar_asset'; wasm_hash?: string; asset?: string };
export type TokenMeta = { decimals?: number | null; symbol?: string | null; source?: string; second_source_decimals?: number };

/** What the wallet knows. The caller fills it from ledger state and its own trusted sources. */
export type Context = {
  network?: string;
  contracts: Record<string, Contract>;
  specs: Record<string, Spec>; // by Wasm hash
  tokens: Record<string, TokenMeta>;
  descriptors: Descriptor[];
  /** Why a contract was left unresolved, when the caller knows (shown as the reason). */
  unresolved?: Record<string, string>;
  /** Set to describe nothing at all, with the reason. */
  refused?: string;
  /** Filled while rendering: tokens an amount needs and `contracts` or `tokens` does not know yet. */
  wanted?: Set<string>;
};

export type Line = { label: string; value: string };
/** An amount as data: the token contract and the whole number, unscaled. */
export type Amount = { token: string; value: string };
export type Described = {
  described: true;
  contract: string;
  function: string;
  intent: string;
  fields: Line[];
  /** Ours, not in the draft: every shown amount as data. Absent when there is none. */
  amounts?: Amount[];
  /** How many arguments are only in `raw`. */
  omitted?: number;
  raw: Line[];
  /** For a Stellar Asset Contract, the asset that was proven to belong to it. */
  asset?: string;
  /** Ours, not in the draft: tokens whose name is only what their own contract says. */
  token_claims?: { symbol: string; contract: string }[];
};
export type NotDescribed = {
  described: false;
  /** Absent for a contract creation or an upload, which call no contract. */
  contract?: string;
  function: string;
  raw: Line[];
  /** The reason, in English. It never repeats the words of a descriptor. */
  not_described: string;
};
/** What to show for one call: check `described` first. */
export type Display = Described | NotDescribed;

class CheckFailure extends Error {}
const fail = (reason: string): never => {
  throw new CheckFailure(reason);
};

const PRINTABLE = /^[\x20-\x7e]+$/;
// Stricter than the draft: "USDC (GA5Z...)" or "000 USDC" are printable, but they fake an issuer or an amount.
const PLAIN_SYMBOL = /^[A-Za-z][A-Za-z0-9._-]*$/;
const INTEGERS = ['u32', 'i32', 'u64', 'i64', 'u128', 'i128'];
const FORMATS: Record<string, string[]> = {
  amount: INTEGERS,
  timestamp: ['u64', 'timepoint'],
  duration: ['u32', 'u64', 'duration'],
  percent: INTEGERS,
  bool: ['bool'],
  enum: ['u32', 'i32', 'u64', 'i64'],
};

const isObject = (v: Json) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o: Json, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const onlyKeys = (o: Json, allowed: string[], where: string) => {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(`${where}: unknown key`);
};
const text = (s: Json, where: string) => {
  if (typeof s !== 'string' || !PRINTABLE.test(s)) fail(`${where} must be non-empty printable ASCII`);
};

const isTupleStruct = (members: { name: string }[]) =>
  members.length > 0 && members.every((m, i) => m.name === String(i));

// ---------- SEP-48 types ----------

/** Follows one path step through the spec (§4.3). */
function stepType(spec: Spec, type: SpecType, step: Json, where: string): SpecType {
  const t: any = type;
  const members = t?.udt ? spec.structs.get(t.udt.name) : undefined;
  if (typeof step === 'number') {
    if (!Number.isInteger(step) || step < -(2 ** 31) || step >= 2 ** 31) fail(`${where}: index is not a 32-bit integer`);
    if (t?.vec) return t.vec.element_type;
    const list: SpecType[] | undefined = t?.tuple
      ? t.tuple.value_types
      : members && isTupleStruct(members)
        ? members.map((m) => m.type)
        : undefined;
    if (!list) return fail(`${where}: an integer does not step into this type`);
    const i = step < 0 ? list.length + step : step;
    if (i < 0 || i >= list.length) fail(`${where}: index ${step} is outside the tuple`);
    return list[i];
  }
  if (typeof step !== 'string' || !members || isTupleStruct(members)) return fail(`${where}: a string does not step into this type`);
  const member = members.find((m) => m.name === step);
  return member ? member.type : fail(`${where}: the struct has no such member`);
}

function pathType(spec: Spec, inputs: { name: string; type: SpecType }[], path: Json, where: string): SpecType {
  if (!Array.isArray(path) || path.length === 0) fail(`${where}: path must be a non-empty array`);
  const input = inputs.find((i) => i.name === path[0]);
  if (!input) return fail(`${where}: the path does not start at an input`);
  return path.slice(1).reduce((t: SpecType, step: Json) => stepType(spec, t, step, where), input.type);
}

// ---------- §4.3 ----------

function validateFunction(spec: Spec, name: string, fd: Json) {
  const entries = spec.functions.get(name) ?? [];
  if (entries.length !== 1) fail(`the spec has ${entries.length} functions named ${name}`);
  const { inputs } = entries[0];
  if (!isObject(fd)) fail('function descriptor is not an object');
  onlyKeys(fd, ['intent', 'auth', 'fields'], 'function');
  text(fd.intent, 'intent');
  if (has(fd, 'auth') && pathType(spec, inputs, fd.auth, 'auth') !== 'address') fail('auth does not end at an address');
  if (has(fd, 'fields') && !Array.isArray(fd.fields)) fail('fields is not an array');

  const seen = new Set<string>();
  (fd.fields ?? []).forEach((f: Json, n: number) => {
    const at = `field ${n}`;
    if (!isObject(f)) fail(`${at} is not an object`);
    onlyKeys(f, ['path', 'label', 'format', 'token', 'decimals', 'true', 'false', 'values'], at);
    text(f.label, `${at}: label`);
    const end = pathType(spec, inputs, f.path, at);
    const key = JSON.stringify(f.path);
    if (seen.has(key)) fail(`${at}: duplicate path`);
    seen.add(key);

    const format = f.format;
    if (has(f, 'format')) {
      if (typeof format !== 'string' || !has(FORMATS, format)) fail(`${at}: unknown format`);
      if (typeof end !== 'string' || !FORMATS[format].includes(end)) fail(`${at}: ${format} does not accept this type`);
    }
    if (has(f, 'token') !== (format === 'amount')) fail(`${at}: token goes with amount only`);
    if (has(f, 'decimals') !== (format === 'percent')) fail(`${at}: decimals goes with percent only`);
    for (const k of ['true', 'false']) {
      if (has(f, k) !== (format === 'bool')) fail(`${at}: true/false go with bool only`);
      if (format === 'bool') text(f[k], `${at}: ${k}`);
    }
    if (has(f, 'values') !== (format === 'enum')) fail(`${at}: values goes with enum only`);

    if (format === 'amount') {
      const t = f.token;
      if (!isObject(t) || Object.keys(t).length !== 1) fail(`${at}: token must be {path} or {self:true}`);
      onlyKeys(t, ['path', 'self'], `${at}: token`);
      if (has(t, 'self')) {
        if (t.self !== true) fail(`${at}: self must be true`);
      } else if (pathType(spec, inputs, t.path, `${at}: token`) !== 'address') fail(`${at}: token path is not an address`);
    }
    if (format === 'percent' && !(Number.isInteger(f.decimals) && f.decimals >= 0 && f.decimals <= 38)) fail(`${at}: decimals out of range`);
    if (format === 'enum') {
      if (!isObject(f.values) || Object.keys(f.values).length === 0) fail(`${at}: values is empty`);
      for (const [k, v] of Object.entries(f.values)) {
        if (!/^(0|-?[1-9][0-9]*)$/.test(k)) fail(`${at}: a values key is not the shortest decimal form of an integer`);
        text(v, `${at}: values`);
      }
    }
  });
}

// ---------- §4.4 ----------

const strkeyOf = (v: Json): string | undefined => (typeof v?.address === 'string' ? v.address : undefined);

function checkForm(type: SpecType, v: Json, where: string) {
  if (typeof type !== 'string') return;
  const address = strkeyOf(v);
  if (type === 'address' && !(address && /^[GC]/.test(address))) fail(`${where} is not an account or contract address`);
  if (type === 'muxed_address' && !(address && /^[GCMW]/.test(address))) fail(`${where} is not an address`);
  if ([...INTEGERS, 'timepoint', 'duration', 'bool'].includes(type) && !(isObject(v) && has(v, type))) fail(`${where} is not an SCV_${type.toUpperCase()}`);
}

type Input = { name: string; type: SpecType };

/** Follows a path through the values. Returns undefined when a vec index is outside the vec. */
function follow(spec: Spec, inputs: Input[], args: Json[], path: Json[], where: string): { type: SpecType; value: Json } | undefined {
  const i = inputs.findIndex((x) => x.name === path[0]);
  let type = inputs[i].type;
  let value = args[i];
  for (const step of path.slice(1)) {
    const next = stepType(spec, type, step, where);
    if (typeof step === 'number') {
      const list = value?.vec;
      if (!Array.isArray(list)) fail(`${where}: the value is not a vector`);
      const t: any = type;
      if (!t.vec) {
        const arity = t.tuple ? t.tuple.value_types.length : spec.structs.get(t.udt.name)!.length;
        if (list.length !== arity) fail(`${where}: expected ${arity} elements, got ${list.length}`);
      }
      const n: number = step < 0 ? list.length + step : step;
      if (n < 0 || n >= list.length) return undefined;
      value = list[n];
    } else {
      if (!Array.isArray(value?.map)) fail(`${where}: the value is not a map`);
      const entry = value.map.find((e: Json) => e.key?.symbol === step);
      if (entry) value = entry.val;
      else if ((next as any)?.option) value = 'void';
      else fail(`${where}: a struct member is missing`);
    }
    type = next;
  }
  return { type, value };
}

// ---------- §3 rendering ----------

export function renderRaw(v: Json): string {
  if (isObject(v)) {
    // §3.0: addresses as strkeys, every kind of integer as a decimal integer.
    for (const k of ['address', 'symbol', ...INTEGERS, 'u256', 'i256', 'timepoint', 'duration']) if (has(v, k)) return String(v[k]);
    if (has(v, 'bool')) return String(v.bool);
  }
  return JSON.stringify(v);
}

const integerOf = (v: Json) => BigInt(v[Object.keys(v)[0]]);

export function scale(value: bigint, decimals: number): string {
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** The asset behind a SAC, only if it hashes to the contract ID (§5.3). */
function sacAsset(ctx: Context, id: string) {
  const c = ctx.contracts[id];
  if (c?.kind !== 'stellar_asset' || !c.asset) return undefined;
  const [code, issuer] = c.asset.split(':');
  try {
    const asset = c.asset === 'native' ? Asset.native() : new Asset(code, issuer);
    if (asset.contractId(ctx.network ?? Networks.PUBLIC) !== id) return undefined;
  } catch {
    return undefined; // the claimed name is not even a valid asset
  }
  return c.asset === 'native' ? { code: 'XLM', issuer: undefined } : { code, issuer };
}

function amount(ctx: Context, token: string, value: bigint, called: string): string {
  const sac = sacAsset(ctx, token);
  if (sac) return `${scale(value, 7)} ${sac.code}${sac.issuer ? ` (${sac.issuer})` : ''}`;
  if (!ctx.contracts[token] || (ctx.contracts[token].kind === 'wasm' && !ctx.tokens[token])) ctx.wanted?.add(token);
  // §5.3: what a Stellar Asset Contract is called comes only from an asset that hashes to its ID.
  const meta = ctx.contracts[token]?.kind === 'stellar_asset' ? {} : (ctx.tokens[token] ?? {});
  const known = Number.isInteger(meta.decimals) && meta.decimals! >= 0 && meta.decimals! <= 38;
  if (typeof meta.decimals === 'number' && typeof meta.second_source_decimals === 'number' && meta.second_source_decimals !== meta.decimals) {
    fail(`two sources give different decimals for ${token}`);
  }
  let symbol = token;
  // A symbol that is not valid UTF-8 arrives as bytes, so anything that is not a string fails too.
  if (meta.symbol !== undefined && meta.symbol !== null) {
    const s: unknown = meta.symbol;
    if (typeof s !== 'string' || !PRINTABLE.test(s)) return fail(`the symbol of ${token} is empty or not printable ASCII`);
    // Otherwise the contract ID stays in place of the symbol, as when there is none (§3.1).
    if (PLAIN_SYMBOL.test(s)) symbol = s.length > 32 ? `${s.slice(0, 32)}...` : s;
  }
  // Without decimals the number is shown unscaled, and no symbol is put next to it (§3.1).
  // The token is named when it is not the called contract, which is already on screen.
  if (!known) return `${value} (raw units${token === called ? '' : ` of ${token}`})`;
  // Anything not from a curated source is treated as what the contract says about itself.
  const unverified = meta.source === 'curated' ? '' : ' (unverified)';
  return `${scale(value, meta.decimals as number)} ${symbol}${unverified}`;
}

function duration(seconds: bigint): string {
  const parts: [bigint, string][] = [
    [seconds / 86400n, 'd'],
    [(seconds % 86400n) / 3600n, 'h'],
    [(seconds % 3600n) / 60n, 'm'],
    [seconds % 60n, 's'],
  ];
  return parts.filter(([n]) => n > 0n).map(([n, u]) => `${n}${u}`).join(' ') || '0s';
}

function renderField(ctx: Context, field: Json, value: Json, token: string | undefined, called: string): string {
  switch (field.format) {
    case 'amount':
      return amount(ctx, token!, integerOf(value), called);
    case 'timestamp': {
      const s = integerOf(value);
      if (s > 253402300799n) fail('timestamp has no RFC 3339 form');
      return new Date(Number(s) * 1000).toISOString().replace('.000Z', 'Z');
    }
    case 'duration':
      return duration(integerOf(value));
    case 'percent': {
      const v = integerOf(value) * 100n;
      return `${scale(v, field.decimals)}%`;
    }
    case 'bool':
      return value.bool ? field.true : field.false;
    case 'enum': {
      const key = integerOf(value).toString();
      return has(field.values, key) ? field.values[key] : fail(`enum value ${key} is not listed`);
    }
    default:
      return renderRaw(value);
  }
}

// ---------- §5.3 ----------

const SAC: Record<string, { inputs: Input[]; descriptor: Json }> = (() => {
  const inputs = (list: string) => list.split(' ').map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] }));
  const amt = (label: string) => ({ path: ['amount'], label, format: 'amount', token: { self: true } });
  const f = (name: string, label: string) => ({ path: [name], label });
  return {
    transfer: {
      inputs: inputs('from:address to:muxed_address amount:i128'),
      descriptor: { intent: 'Send tokens', auth: ['from'], fields: [amt('Amount'), f('to', 'Recipient'), f('from', 'From')] },
    },
    approve: {
      inputs: inputs('from:address spender:address amount:i128 live_until_ledger:u32'),
      descriptor: {
        intent: 'Approve token spending',
        auth: ['from'],
        fields: [f('spender', 'Spender'), amt('Allowance'), f('live_until_ledger', 'Expires (ledger)'), f('from', 'Owner')],
      },
    },
    burn: {
      inputs: inputs('from:address amount:i128'),
      descriptor: { intent: 'Burn tokens', auth: ['from'], fields: [amt('Amount'), f('from', 'From')] },
    },
    trust: { inputs: inputs('addr:address'), descriptor: { intent: 'Add trustline', auth: ['addr'], fields: [f('addr', 'Account')] } },
  };
})();

// ---------- invocation ----------

export type Call = { contract_address: string; function_name: string; args: Json[] };
type Plan = { inputs: Input[]; spec: Spec; descriptor: Json; asset?: string };

/** Resolves and validates the descriptor that applies to a call (§4.1 to §4.3). Throws the reason when none does. */
function plan(ctx: Context, call: Call): Plan {
  const contract = ctx.contracts[call.contract_address];
  if (!contract) return fail(ctx.unresolved?.[call.contract_address] ?? 'the contract could not be resolved');
  if (contract.kind === 'stellar_asset') {
    const sac = sacAsset(ctx, call.contract_address);
    if (!sac) return fail('no asset the wallet holds hashes to this contract ID');
    if (!has(SAC, call.function_name)) return fail('this Stellar Asset Contract function has no built-in rule');
    const { inputs, descriptor } = SAC[call.function_name];
    const asset = sac.issuer ? `${sac.code} (issuer ${sac.issuer})` : 'XLM (native asset)';
    return { inputs, spec: { functions: new Map(), structs: new Map() }, descriptor, asset };
  }
  const hash = contract.wasm_hash!;
  // §4.2: one document at most and never merged, so the order of the list is the priority.
  const document = ctx.descriptors.find((d) => d.wasm_hashes.includes(hash));
  if (!document) return fail('no descriptor for this Wasm');
  if (!has(document.functions, call.function_name)) return fail('no descriptor for this function');
  const spec = ctx.specs[hash];
  if (!spec) return fail('the Wasm has no readable spec');
  const descriptor = document.functions[call.function_name];
  try {
    validateFunction(spec, call.function_name, descriptor);
  } catch (e) {
    if (e instanceof CheckFailure) fail(`descriptor invalid: ${e.message}`);
    throw e;
  }
  return { inputs: spec.functions.get(call.function_name)![0].inputs, spec, descriptor };
}

/** §4.4 plus the described view. `authorizer` is set for authorization nodes. */
function apply(ctx: Context, p: Plan, call: Call, authorizer?: string) {
  const { spec, inputs, descriptor } = p;
  const args = call.args;
  if (args.length !== inputs.length) fail(`expected ${inputs.length} arguments, got ${args.length}`);

  if (descriptor.auth) {
    const at = follow(spec, inputs, args, descriptor.auth, 'auth');
    if (!at) fail('auth index is outside the vector');
    checkForm('address', at!.value, 'auth');
    if (authorizer !== undefined && at!.value.address !== authorizer) fail('the address at the auth path is not the authorizer');
  }

  const fields: Line[] = [];
  const claims = new Map<string, string>();
  const amounts: Amount[] = [];
  let outside = 0;
  for (const [n, field] of (descriptor.fields ?? []).entries()) {
    // §6: a reason may be shown when a check fails, so it never carries the descriptor's own words.
    const where = `field ${n}`;
    const found = follow(spec, inputs, args, field.path, where);
    if (!found) {
      outside += 1;
      continue;
    }
    checkForm(found.type, found.value, where);
    let token: string | undefined;
    if (field.format === 'amount') {
      if (field.token.self) token = call.contract_address;
      else {
        const t = follow(spec, inputs, args, field.token.path, `${where} token`);
        if (!t) fail(`${where}: token index is outside the vector`);
        token = strkeyOf(t!.value);
        if (!token?.startsWith('C')) fail(`${where}: the token is not a contract address`);
      }
    }
    const claimed = token && !sacAsset(ctx, token) && ctx.tokens[token];
    if (claimed && claimed.source !== 'curated' && typeof claimed.symbol === 'string') claims.set(token!, claimed.symbol);
    fields.push({ label: field.label, value: renderField(ctx, field, found.value, token, call.contract_address) });
    if (token) amounts.push({ token, value: String(integerOf(found.value)) });
  }
  const listed = new Set((descriptor.fields ?? []).map((f: Json) => f.path[0]));
  const omitted = inputs.filter((i) => !listed.has(i.name)).length + outside;
  return { fields, amounts, omitted, claims: [...claims].map(([contract, symbol]) => ({ symbol, contract })) };
}

function rawLines(names: Input[] | undefined, args: Json[]): Line[] {
  return args.map((a, i) => ({ label: names && names.length === args.length ? names[i].name : `arg ${i}`, value: renderRaw(a) }));
}

/** Spec names, allowed on raw views of host function invocations only (§6). */
function specInputs(ctx: Context, call: Call): Input[] | undefined {
  const hash = ctx.contracts[call.contract_address]?.wasm_hash;
  const entries = hash ? ctx.specs[hash]?.functions.get(call.function_name) : undefined;
  return entries?.length === 1 ? entries[0].inputs : undefined;
}

/**
 * Renders one call. `node` is given for an authorization node: `authorizer` is the entry's
 * authorizer, and `refused` states why the entry allows no description at all.
 */
export function display(ctx: Context, call: Call, node?: { authorizer?: string; refused?: string }): Display {
  const base = { contract: call.contract_address, function: call.function_name };
  try {
    const refused = ctx.refused ?? node?.refused;
    if (refused) fail(refused);
    const p = plan(ctx, call);
    if (node && !p.descriptor.auth) fail('the descriptor sets no auth path');
    const { fields, amounts, omitted, claims } = apply(ctx, p, call, node?.authorizer);
    return {
      ...base,
      described: true,
      intent: p.descriptor.intent,
      fields,
      ...(amounts.length ? { amounts } : {}),
      ...(omitted ? { omitted } : {}),
      raw: rawLines(p.inputs, call.args),
      ...(p.asset ? { asset: p.asset } : {}),
      ...(claims.length ? { token_claims: claims } : {}),
    };
  } catch (e) {
    // Whatever goes wrong while describing one call, that call is still shown raw.
    const reason = e instanceof CheckFailure ? e.message : 'the call could not be checked';
    return { ...base, described: false, raw: rawLines(node ? undefined : specInputs(ctx, call), call.args), not_described: reason };
  }
}
