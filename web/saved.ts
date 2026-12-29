// A reader backed by saved ledger data, so the examples go through the same code without the network.
import { specFromBase64 } from '../src/load.ts';
import type { NetworkName, Reader } from '../src/network.ts';

export type Saved = { executable: any; name?: string; symbol?: string; decimals?: number; spec?: string };
export type Example = {
  id: string;
  title: string;
  note: string;
  network: NetworkName;
  xdr: string;
  ledger: Record<string, Saved>;
};

export function savedReader(ledger: Record<string, Saved>): Reader {
  const missing = (what: string): never => {
    throw new Error(`${what} is not part of this saved example`);
  };
  return {
    // The examples are read as they were saved, as if about to be signed.
    transaction: async () => null,
    taggedWasmHash: async () => missing('an executable tag'),
    executable: async (id) => ({ executable: (ledger[id] ?? missing(id)).executable }),
    spec: async (hash) => {
      const found = Object.values(ledger).find((entry) => entry.executable?.wasm === hash && entry.spec);
      return specFromBase64(found?.spec ?? missing('this spec'));
    },
    getter: async (id, name) => (ledger[id] ?? missing(id))[name],
  };
}
