# Descriptor Kit

**See what a Soroban contract call really does before you sign it.**

[Live demo](https://descriptor-kit.vercel.app/) · Built for Stellar Hacks: Full Orbit

A wallet can show you a function name and `1000000000`. It cannot tell you that you are about to let a
stranger spend 100 USDC. Descriptor Kit can. Paste what you are asked to sign and read it in plain words:
what happens, how much, to whom and until when. If something cannot be checked against the ledger, you get
the raw data and the reason, never a guess.

## For judges, 60 seconds

No keys or accounts. Steps 3 and 4 need Node.js 22.18 or newer.

1. Open the [live demo](https://descriptor-kit.vercel.app/). A fake USDC is already on screen with its warning.
2. Open **Descriptor Check** and switch to **Altered by us for the demo**: every transaction turns `HIDDEN_OUTFLOW`.
3. `npm install && npm run verify`: reads our four Testnet transactions from the network and computes the saved report again.
4. `npm test`: 85 tests.

| Criterion | What to look at | Proof |
| --- | --- | --- |
| Working product | Paste a hash, a transaction or an authorization and read it | `npm run dev`, `npm run verify`, [our Testnet transactions](docs/testnet.md) |
| Innovation | A descriptor is not taken at its word: what it shows is compared with what left | `npm run check`, [the report](docs/descriptor-check.md): 7 Mainnet transactions of others, 2 descriptors, of which 1 no longer matches its contract |
| Market fit | A wallet or dApp calls one function, `explain`, and gets words or raw data with the reason | [Use it in your code](#use-it-in-your-code) |
| Code quality | Small library, tests that run without the network, public cases of another project | `npm test`, `npm run typecheck`, 23 of 23 cases ([how](#check-it-yourself)) |

![A transfer of a token named USDC, with a warning that Circle did not issue it](docs/screenshot.png)

## Who it is for

- **Wallet and dApp developers** who want to show readable signing requests with a small library.
- **Anyone** who wants to check a transaction before signing it.

## How to run

Needs [Node.js](https://nodejs.org) 22.18 or newer. No keys, accounts or environment variables.

```
npm install
npm run dev
```

Open http://localhost:5173 and press any example. The examples use saved ledger data, so they work offline.
Then paste one of the hashes below to read the live network.

## What it catches

| What you are asked to sign | What you see |
| --- | --- |
| `approve(…, 10000000000, …)` | "Approve token spending", 1000 XLM, who can spend it and until which ledger |
| A token called USDC that Circle did not issue | A warning and the full address of the real issuer |
| A token whose name imitates an issuer, like `USDC (GA5Z…)` | The contract ID instead of the fake name |
| A contract call with other operations next to it | A warning, every operation listed, and no friendly description |
| A single authorization instead of a transaction (`signAuthEntry`) | Who authorizes, until when, and everything it allows underneath |
| The hash of a contract transfer that failed | "This transaction FAILED" |
| A contract without a descriptor | Raw data and the reason |

## On Stellar testnet

These transactions were sent by us with `npm run demo`. Paste any hash into the page with Testnet selected.

| Transaction | What the page says | Hash |
| --- | --- | --- |
| Send 1 XLM | Send tokens, 1 XLM | `8d302a8604505936d272add469f863b22214d1da5663431f0f495f1904927fc8` |
| Let another account spend 1000 XLM | Approve token spending, 1000 XLM | `5b23f29d73fa0ea98207c52c20922452d9c4eafd04881d41fa35646eda72516a` |
| Send 100 of our own fake USDC | Warning: not issued by Circle | `d312f21eb62703aa9521c1dce71bd8c2080df33e23cb791ea30c55a309034859` |
| Send 0.1 XLM to a W address | Send tokens, with the full W address | `5bf6c2b207dccd1d98bc831c51a0c1ab20fe65ecea2c71c5a354ce3ef6961787` |

The Aquarius swap among the examples is a real Mainnet transaction made by someone else. It is there to show
a third-party contract, not as activity of ours.

## Check a descriptor against what really happened

```
npm run check -- descriptors/aquarius-front.json --network mainnet 02c785c9a74a500a78025552cf44766a58885236aba2396a456d9651c3e08a44
```

For each transaction that already ran, it explains the call with that descriptor, reads the token events of the
transaction and adds up what left the accounts that authorized it. It only reads.

| Result | Meaning |
| --- | --- |
| `MATCHES` | Everything that left is covered by an amount the description shows |
| `HIDDEN_OUTFLOW` | A token left and the description shows no amount of it |
| `AMOUNT_MISMATCH` | More left than the description shows |
| `NOT_DESCRIBED` | The descriptor does not describe the call |
| `UNCLEAR` | It cannot be told: a failed transaction, events that cannot be read, an allowance granted, or an event that claims to be an asset it is not. It never counts as a match |

Each token that left also says where a wallet following the draft shows the payment:

| Level | Meaning |
| --- | --- |
| `summary` | In the description of the called function |
| `authorization tree only` | The summary omits it. It is listed only as a transfer under the authorization |
| `nowhere` | In neither one. Only this is hidden from every wallet that follows the draft |

The results for 7 transactions are saved in [docs/descriptor-check.md](docs/descriptor-check.md) and shown in the
**Descriptor Check** view of the page. `npm run report` reads them again and `npm run verify` computes them again
from the saved data.

`descriptors/altered/aquarius-front-hides-payment.json` is **altered by us for the demo**: it drops "You pay".
The same command with it answers `HIDDEN_OUTFLOW`, level `authorization tree only`: the transfer of XLM is
still listed under the authorization. The page never uses it as a descriptor of its own.

The Aquarius transaction was made by someone else. An RPC node keeps events for about a week, so for older
Mainnet transactions they are read from the [public ledger archive](https://registry.opendata.aws/aws-public-blockchain/).

**Limits**

- It compares amounts, not labels. A descriptor that says "you receive" where it should say "you pay", with the
  right amount, is not detected.
- Only what leaves is checked. The amount shown as received is not compared with what arrived.
- It trusts the events. A token that moves balances without emitting an event is not seen.
- Only the description of the called function is judged, not the calls listed under its authorization.

## Use it in your code

Not on npm yet. From this repository, `npm install && npm pack` builds a package you can install in your project.

```ts
import { explain, parseDescriptor } from 'descriptor-kit';

const result = await explain(xdrOrHash, 'testnet', { descriptors: [parseDescriptor(json)] });
const call = result.operations[0].invocation;

if (call.described) {
  console.log(call.intent); // Approve token spending
  for (const { label, value } of call.fields) console.log(`${label}: ${value}`); // Allowance: 1000 XLM
} else {
  console.log(`Not described: ${call.not_described}`, call.raw);
}
console.log(result.warnings); // This “USDC” was NOT issued by Circle. Issuer: G...
```

- `descriptors` is optional. Transfers, approvals, burns and trustlines of Stellar assets need none.
- `tokens` is your own list of trusted tokens. Any other name is marked as unverified.
- Instead of `'testnet'` or `'mainnet'`, pass `{ passphrase, rpc, horizon, headers, timeout }` to use your own node.
- `reader` replaces the network completely, for tests or your own indexer.
- Bad input throws an `ExplainError` with a stable `code`.

## How it works

```mermaid
flowchart LR
  A["Transaction, authorization or hash"] --> B["transaction.ts<br/>decode"]
  B --> C["network.ts<br/>which code is each contract?"]
  C --> D["core.ts<br/>check descriptor and arguments"]
  D -->|every check passes| E["Plain words"]
  D -->|any doubt| F["Raw data and the reason"]
```

It follows the draft standard
[Contract Display Descriptors](https://github.com/overcat/stellar-protocol/blob/sep-contract-display-descriptors/ecosystem/sep_contractdisplaydescriptors.md)
(read at commit 19e64bc, 11 December 2026). A descriptor is a small JSON file tied to the exact code of a contract.
If the contract is upgraded, the old description stops applying.

- **All or nothing.** One failed check and the whole call is shown raw.
- **Assets are proven.** An asset name counts only if it hashes to the contract address.
- **The past is read as the past.** A sent transaction is described for the code that ran then. If that cannot
  be confirmed, it is shown raw.
- **Recent protocol features.** Address-bound authorizations, delegated signers, executable references (CAP-85)
  and W addresses.
- **No server.** It runs in the browser, reads public nodes, asks for no keys and signs nothing.

| Path | What it is |
| --- | --- |
| `src/core.ts` | Descriptor validation, argument checks and rendering |
| `src/transaction.ts` | Envelopes, authorization entries and `signAuthEntry` preimages |
| `src/network.ts` | Reads contracts, code and token data from Horizon and RPC |
| `src/load.ts` | Strict JSON and contract specs |
| `src/warnings.ts` | Lookalike assets and unlimited allowances |
| `src/check.ts` | Compares the shown amounts with the token events of a sent transaction |
| `scripts/` | The testnet demo, `check`, `report` and `verify` |
| `web/` | The page, its saved examples and the Descriptor Check view |
| `scripts/demo-testnet.ts` | Creates the testnet accounts and sends the demo transactions |

## Check it yourself

```
npm test                        # 85 tests
npm run verify                  # our 4 Testnet transactions and the saved report
npm run typecheck
git clone https://github.com/KHADEVS/soroban-clear-sign-cases ../casos
npm run conformance -- ../casos # 23 of 23 public cases
npm run demo                    # sends new testnet transactions, saved to out/demo.json
```

The 23 cases were written by another project from the same draft. Matching them does not prove that the whole
draft is covered. `test/rules.test.ts` goes through the rules of the draft one by one. The code was reviewed with AI
assistance. This is not a professional audit.

`npm run demo` creates throwaway testnet accounts. Their keys stay in `.keys.json`, which is gitignored.

## What is unfinished or simulated

- **Simulated:** the examples on the page use saved ledger data and are shown as if you were about to sign them.
  All of them except the Aquarius swap were built for the demo and never sent.
- **Live network:** reading real Testnet and Mainnet data was tested from the terminal and from the page in headless
  Chrome. Other browsers and phones were not tried.
- **Few descriptors:** only the two bundled Aquarius ones. The draft does not define yet how to distribute them,
  so other contracts are shown raw. One of the two, `aquarius-router`, was written for code its contract no longer
  runs, so it describes no new call.
- **Saved report:** its events are as a node or the public ledger archive sent them. `npm run verify` computes the
  verdicts again from them and does not ask for them again.
- **Busy contracts in the past:** a sent transaction may be shown raw if its contract changed since. We have no
  way to read past ledger state.
- **Not described:** contract deployments and classic operations. They are shown raw.
- **Not verified:** signatures are counted, not checked.
- **A limit of 40 contracts** is looked up per transaction. The rest are shown raw, and it says so.
- **Stricter than the draft:** token symbols may only use letters, digits, `.`, `_` and `-`. Otherwise the
  contract ID is shown.
- **Not a guarantee:** a descriptor is a claim by its author, not proof that a contract is honest.

## Credits

- [KHADEVS/soroban-clear-sign-cases](https://github.com/KHADEVS/soroban-clear-sign-cases) by Khadim (MIT): the
  conformance cases, the Aquarius descriptors and the saved Aquarius ledger data.
- The authors of the draft, Jun Luo and Khadim.

MIT license. See [LICENSE](LICENSE).
