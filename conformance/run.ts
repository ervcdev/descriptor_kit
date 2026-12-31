// Runs the cases of github.com/KHADEVS/soroban-clear-sign-cases (MIT) against this library.
// Usage: node conformance/run.ts <path to that repository> [case id to show in detail]
// Compared: everything a wallet shows. Not compared: the wording of reasons (§6 leaves it free).
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Context, Json } from '../src/core.ts';
import { parseDescriptor, specFromBase64, specFromEntries } from '../src/load.ts';
import { authEntry, operation, parseEnvelope } from '../src/transaction.ts';

const [root, only] = process.argv.slice(2);
if (!root) throw new Error('usage: node conformance/run.ts <cases repository> [case id]');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const load = (p: string) => JSON.parse(read(p));

const specs: Context['specs'] = {};
for (const dir of ['real/specs', 'specs']) {
  for (const file of fs.readdirSync(path.join(root, dir))) {
    const j = load(`${dir}/${file}`);
    specs[file.replace('.json', '')] = j.contractspecv0 ? specFromBase64(j.contractspecv0) : specFromEntries(j.entries);
  }
}

function run(test: Json) {
  const ignored: string[] = [];
  const descriptors = test.descriptors.flatMap((p: string) => {
    try {
      return [parseDescriptor(read(p))];
    } catch {
      ignored.push(p);
      return [];
    }
  });
  const contracts = load('real/contracts.json');
  delete contracts._note;
  const ctx: Context = {
    contracts: { ...contracts, ...test.contracts },
    tokens: { ...load('real/tokens.json'), ...test.tokens },
    specs,
    descriptors,
  };
  let operations: Json[] = [];
  if (test.transaction) {
    operations = parseEnvelope(load(test.transaction).envelope_xdr).map((o) => operation(ctx, o));
  } else if (test.invocation) {
    operations = [operation(ctx, { host: { invoke_contract: test.invocation }, auth: [] })];
  }
  const standalone = (test.auth ?? []).map((e: Json) => authEntry(ctx, e, undefined, true));
  return { operations, ...(standalone.length ? { standalone_auth: standalone } : {}), ...(ignored.length ? { documents_ignored: ignored } : {}) };
}

// Reasons and notes are free text: only their presence is compared.
// These are additions of this library, so the cases cannot expect them.
const OURS = ['notes', 'token_claims', 'delegates', 'same_call', 'amounts'];
const normal = (v: Json): Json => {
  if (Array.isArray(v)) return v.map(normal);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !OURS.includes(k))
      .map(([k, x]) =>
        k === 'not_described' || k === 'note' ? [k, true] : k === 'documents_ignored' ? [k, (x as string[]).map((s) => s.split(':')[0])] : [k, normal(x)],
      ),
  );
};

function firstDifference(a: Json, b: Json, at = ''): string | undefined {
  if (isDeepStrictEqual(a, b)) return undefined;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDifference(a[k], b[k], `${at}.${k}`);
      if (d) return d;
    }
  }
  const show = (x: Json) => String(JSON.stringify(x)).slice(0, 160);
  return `${at}\n      expected ${show(a)}\n      got      ${show(b)}`;
}

const cases = fs.readdirSync(path.join(root, 'cases')).filter((f) => f.endsWith('.json'));
let passed = 0;
for (const file of cases) {
  const test = load(`cases/${file}`);
  if (only && test.id !== only) continue;
  let difference: string | undefined;
  try {
    difference = firstDifference(normal(test.expected), normal(run(test)));
  } catch (e) {
    difference = `crashed: ${(e as Error).stack?.split('\n').slice(0, 3).join(' | ')}`;
  }
  if (difference) console.log(`FAIL ${test.id}\n    ${difference}`);
  else passed += 1;
}
console.log(`${passed} of ${only ? 1 : cases.length} cases match`);
process.exitCode = passed === (only ? 1 : cases.length) ? 0 : 1;
