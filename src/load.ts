// Loading descriptor documents (§1) and SEP-48 specs.
import { contract } from '@stellar/stellar-sdk';
import type { Descriptor, Json, Spec } from './core.ts';

/** JSON.parse that rejects duplicate keys in any object (§1). */
export function parseStrict(source: string): Json {
  const value = JSON.parse(source); // syntax first, so the scan below only sees valid JSON
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  const token = /"(?:\\.|[^"\\])*"|[{}\[\],:]/g;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    const t = m[0];
    if (t === '{') (stack.push(new Set()), (expectKey = true));
    else if (t === '[') (stack.push(null), (expectKey = false));
    else if (t === '}' || t === ']') (stack.pop(), (expectKey = false));
    else if (t === ',') expectKey = stack[stack.length - 1] !== null;
    else if (t === ':') expectKey = false;
    else if (expectKey) {
      const key = JSON.parse(t);
      const keys = stack[stack.length - 1]!;
      if (keys.has(key)) throw new Error(`duplicate key "${key}"`);
      keys.add(key);
    }
  }
  return value;
}

export function parseDescriptor(source: string): Descriptor {
  const d = parseStrict(source);
  if (d?.version !== 1) throw new Error('unknown descriptor version');
  const hashes = d.wasm_hashes;
  if (!Array.isArray(hashes) || !hashes.length || !hashes.every((h: Json) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) {
    throw new Error('wasm_hashes must be 64 lowercase hex characters each');
  }
  if (!d.functions || typeof d.functions !== 'object' || Array.isArray(d.functions)) throw new Error('functions must be an object');
  return d;
}

/** From SEP-48 entries in XDR-JSON form. */
export function specFromEntries(entries: Json[]): Spec {
  const spec: Spec = { functions: new Map(), structs: new Map() };
  for (const e of entries) {
    if (e.function_v0) {
      const { name, inputs } = e.function_v0;
      spec.functions.set(name, [...(spec.functions.get(name) ?? []), { inputs }]);
    } else if (e.udt_struct_v0) {
      spec.structs.set(e.udt_struct_v0.name, e.udt_struct_v0.fields);
    }
  }
  return spec;
}

/** From the base64 `contractspecv0` section of a Wasm. */
export function specFromBase64(section: string): Spec {
  const entries = new contract.Spec(section).entries;
  return specFromEntries(entries.map((e: any) => e.toJson()));
}
