// The contract events of a transaction that ran. An RPC node keeps them for about a week; for older
// Mainnet transactions they come from the public archive of whole ledgers (SEP-54, on AWS Open Data).
// Node only: the archive is compressed with zstd.
import zlib from 'node:zlib';
import { xdr } from '@stellar/stellar-sdk';
import type { Json } from '../src/core.ts';
import { NETWORKS, retried, type NetworkName } from '../src/network.ts';

const ARCHIVE = 'https://aws-public-blockchain.s3.us-east-2.amazonaws.com/v1.1/stellar/ledgers/pubnet';
/** Ledgers per folder of the archive. It has one ledger per file. */
const FOLDER = 64_000;

export type Events = { events: Json[]; source: string };

const download = (url: string, init?: RequestInit) =>
  retried(
    60_000,
    () => true,
    async (limit) => {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(limit) });
      return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
    },
  );

async function fromRpc(hash: string, network: NetworkName): Promise<Events | undefined> {
  const request = { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash } };
  const { status, body } = await download(NETWORKS[network].rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
  if (status !== 200) throw new Error(`the RPC node answered ${status}`);
  const found = JSON.parse(body.toString()).result;
  if (found?.status === 'FAILED') return { source: 'RPC node', events: [] };
  if (found?.status !== 'SUCCESS') return undefined;
  // A node without event support sends none: that is not the same as a transaction without events.
  const lists: string[][] | undefined = found.events?.contractEventsXdr;
  if (!lists) throw new Error('the RPC node sent no events');
  return { source: 'RPC node', events: lists.flat().map((e) => (xdr as any).ContractEvent.fromXdr(e, 'base64').toJson()) };
}

/** Folders and files are named so that newer ledgers sort first. */
const inverted = (ledger: number) => (0xffffffff - ledger).toString(16).toUpperCase().padStart(8, '0');

async function fromArchive(hash: string, ledger: number): Promise<Events> {
  const first = ledger - (ledger % FOLDER);
  const url = `${ARCHIVE}/${inverted(first)}--${first}-${first + FOLDER - 1}/${inverted(ledger)}--${ledger}.xdr.zst`;
  const { status, body } = await download(url);
  if (status !== 200) throw new Error(`the ledger archive answered ${status}`);
  // A batch is: first ledger, last ledger, how many, and then each LedgerCloseMeta.
  const batch = zlib.zstdDecompressSync(body);
  if (batch.readUInt32BE(0) !== ledger || batch.readUInt32BE(8) !== 1) throw new Error('the archive file holds other ledgers');
  const meta = Object.values((xdr as any).LedgerCloseMeta.fromXdr(batch.subarray(12)).toJson())[0] as Json;
  const found = meta.tx_processing.find((tx: Json) => {
    const outer = tx.result.result.result;
    const inner = outer.tx_fee_bump_inner_success ?? outer.tx_fee_bump_inner_failed;
    return tx.result.transaction_hash === hash || inner?.transaction_hash === hash;
  });
  if (!found) throw new Error('the transaction is not in that ledger of the archive');
  const applied = found.tx_apply_processing;
  // Events of the operations only: the ones of the transaction itself are the fee.
  const events: Json[] | undefined = applied.v4 ? applied.v4.operations.flatMap((op: Json) => op.events) : applied.v3?.soroban_meta?.events;
  if (!events) throw new Error('this ledger format carries no events');
  return { source: 'public ledger archive', events };
}

export async function transactionEvents(hash: string, ledger: number, network: NetworkName): Promise<Events> {
  const recent = await fromRpc(hash, network);
  if (recent) return recent;
  if (network !== 'mainnet') throw new Error('the RPC node no longer keeps this transaction, and only Mainnet has an archive here');
  return fromArchive(hash, ledger);
}
