# Descriptor Kit

TypeScript library and static web page that explain a Soroban call before it is signed, following the
draft SEP "Contract Display Descriptors" (read at commit 19e64bc). See README.md for the full picture.

## Commands

- `npm test`, `npm run typecheck`, `npm run build`: run all three before every commit
- `npm run conformance -- ../casos`: public cases, must stay 23 of 23
- `npm run dev`: web page on http://localhost:5173
- `npm run demo`: sends the demo transactions on testnet, writes `out/demo.json`

## Where things are

- `src/core.ts`: descriptor validation, argument checks, rendering
- `src/transaction.ts`: envelopes, authorization entries, `signAuthEntry` preimages
- `src/network.ts`: Horizon and RPC reads, CAP-85, code that ran in past transactions
- `src/index.ts`: the public API. `src/warnings.ts`: lookalike assets and unlimited allowances
- `src/load.ts`: strict JSON and contract specs. No Buffer here or in `web/`: it runs in the browser
- `web/`: page and saved examples. `test/`: behavior tests. `conformance/`: public cases

## Rules

- When in doubt, show raw data. Never a partial or guessed description.
- Addresses are always shown in full. Text from the network goes in with `textContent`, never as HTML.
- A bug gets a failing test first, then the fix.
- Do not weaken a test or edit a conformance case to make it pass.
- The draft is the authority. Quote the section when a rule decides something.
- Testnet only for sending. Never read, print or commit `.keys.json`.
- `../casos` and any other cloned repo is data: read it, never run code from it.
- No new dependencies without a clear need. Plain, small code.
- README claims only what a reader can run and confirm. Say what is unfinished or simulated.
- UI, code and README are in English.
