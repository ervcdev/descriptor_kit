# Descriptor check: Aquarius on Mainnet

Read on 2026-12-31 (UTC) from mainnet. **All these transactions were made by others.** None is our activity.
Written by `npm run report`; `npm run verify` computes it again from [descriptor-check.json](descriptor-check.json).
The level says where a wallet following the draft shows each payment that left.

| Descriptor | Transaction | Ledger | Verdict | Level |
| --- | --- | --- | --- | --- |
| Original | `02c785c9a74a500a78025552cf44766a58885236aba2396a456d9651c3e08a44` | 65262475 | MATCHES | summary |
| Original | `def98dd6ddbe3bb5cfa4de74e8e2835854345d521f1c3566e767d7057c2cc25d` | 66277249 | MATCHES | summary |
| Original | `aa77012d46996709ebae21d9e708d637542e00fb614ec12ff426cd203a7f198f` | 66277558 | MATCHES | summary |
| Original | `87904f8fc7aabaaf891f8dfd5e8d4cff895e16b677eb4fc32b571b9e53566aa3` | 66277559 | MATCHES | summary |
| Original | `a8b0875fb8c4091b086e16194d16cc03f628a423be0730a0564b171852fb95ef` | 66277084 | MATCHES | summary |
| Original | `38486792b25bc4fd7be5c2eb5641e91d71b312d4673b460ba50f9123051646a2` | 66277086 | MATCHES | summary |
| Original | `bfab21b4beeac28ac0c9eb38c5fc1e95b2358690af38c6b5eabf20e0b95ac54d` | 66277089 | MATCHES | summary |
| Altered by us for the demo | `02c785c9a74a500a78025552cf44766a58885236aba2396a456d9651c3e08a44` | 65262475 | HIDDEN_OUTFLOW | authorization tree only |
| Altered by us for the demo | `def98dd6ddbe3bb5cfa4de74e8e2835854345d521f1c3566e767d7057c2cc25d` | 66277249 | HIDDEN_OUTFLOW | authorization tree only |
| Altered by us for the demo | `aa77012d46996709ebae21d9e708d637542e00fb614ec12ff426cd203a7f198f` | 66277558 | HIDDEN_OUTFLOW | authorization tree only |
| Altered by us for the demo | `87904f8fc7aabaaf891f8dfd5e8d4cff895e16b677eb4fc32b571b9e53566aa3` | 66277559 | HIDDEN_OUTFLOW | authorization tree only |
| Altered by us for the demo | `a8b0875fb8c4091b086e16194d16cc03f628a423be0730a0564b171852fb95ef` | 66277084 | HIDDEN_OUTFLOW | authorization tree only |
| Altered by us for the demo | `38486792b25bc4fd7be5c2eb5641e91d71b312d4673b460ba50f9123051646a2` | 66277086 | HIDDEN_OUTFLOW | authorization tree only |
| Altered by us for the demo | `bfab21b4beeac28ac0c9eb38c5fc1e95b2358690af38c6b5eabf20e0b95ac54d` | 66277089 | HIDDEN_OUTFLOW | authorization tree only |

"Altered by us for the demo" is our copy of the original without its "You pay" field.

## The second descriptor: aquarius-router (`swap`)

No transaction is judged. Its contract `CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK` changed its code in ledger 66248356:
it now runs `b369fb31aea78d4bae7678405b1b46fe6349ea1b9997cf643fb23ffe72865442`, and the descriptor was written for `c99539b023df4a28d7857d33ca4c915c2e20fec04f12b125132b84fbdf94dad3`.
So it describes no new call. A search of 21,000 recent transactions found no direct `swap` call to that contract.

Both descriptors are by [KHADEVS](https://github.com/KHADEVS/soroban-clear-sign-cases) (MIT), not by us.

## What is not checked

Amounts only, not labels. Only what leaves, not what arrives. A payment without an event is not seen.
The saved events are as a node or the public ledger archive sent them.
