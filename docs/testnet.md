# Testnet transactions

Sent by us with `npm run demo` on 26 December 2026. All four succeeded. Each explanation was compared with what
Horizon and RPC report for that transaction.

| Transaction | Ledger | What the tool says | What happened on the ledger | Hash |
| --- | --- | --- | --- | --- |
| Send 1 XLM | 6454090 | Send tokens, 1 XLM | 1 XLM moved from alice to bob | [`8d302a8604505936d272add469f863b22214d1da5663431f0f495f1904927fc8`](https://stellar.expert/explorer/testnet/tx/8d302a8604505936d272add469f863b22214d1da5663431f0f495f1904927fc8) |
| Let bob spend 1000 XLM | 6454091 | Approve token spending, 1000 XLM, until ledger 6471369 | `approve` event and an allowance of 10000000000 stroops until ledger 6471369 | [`5b23f29d73fa0ea98207c52c20922452d9c4eafd04881d41fa35646eda72516a`](https://stellar.expert/explorer/testnet/tx/5b23f29d73fa0ea98207c52c20922452d9c4eafd04881d41fa35646eda72516a) |
| Send 100 of our own fake USDC | 6454092 | Send tokens, with a warning that Circle did not issue it | 100 USDC of our test issuer moved from alice to bob | [`d312f21eb62703aa9521c1dce71bd8c2080df33e23cb791ea30c55a309034859`](https://stellar.expert/explorer/testnet/tx/d312f21eb62703aa9521c1dce71bd8c2080df33e23cb791ea30c55a309034859) |
| Send 0.1 XLM to a W address | 6454093 | Send tokens, with the full W address | 0.1 XLM credited to the contract with muxed id 42 | [`5bf6c2b207dccd1d98bc831c51a0c1ab20fe65ecea2c71c5a354ce3ef6961787`](https://stellar.expert/explorer/testnet/tx/5bf6c2b207dccd1d98bc831c51a0c1ab20fe65ecea2c71c5a354ce3ef6961787) |

## Test accounts

- alice: `GARP5RSGMRJWYBSY6EK6OQE46SULEID3HBTTHSWD3KVXJSXPM6GQH7UJ`
- bob: `GARAQ5LDP4MCUFUC5JIAXKGJNDZ2LPWLVD3HFEAZSQLZVFZ42YYT5CW3`
- impostor, issuer of the fake USDC: `GCQ4HLUVUCBQK2TCF3DZZ7TZFKQGOWKTYAO6TC3CA6BKUFPL2NC725YX`

Testnet is reset from time to time. After a reset these hashes stop resolving, and `npm run demo` sends new ones.
