// Warnings of ours, not part of the draft: names that copy a well-known asset, and unlimited allowances.
import { Networks } from '@stellar/stellar-sdk';
import type { Display } from './core.ts';

/** Circle's own issuers, from its developer docs. */
const CIRCLE: Record<string, Record<string, string>> = {
  [Networks.TESTNET]: {
    USDC: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    EURC: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO',
  },
  [Networks.PUBLIC]: {
    USDC: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    EURC: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
  },
};
// The largest i64, the usual way to ask for everything. It is 18 times the XLM ever issued.
const PRACTICALLY_UNLIMITED = 2n ** 63n - 1n;

/** `network` is the passphrase. */
export function warnings(display: Display, network: string): string[] {
  if (!display.described) return [];
  const found = new Set<string>();
  const shown = [display.asset, ...display.fields.map((field) => field.value)].join(' ');

  // Issued assets: the issuer is proven, so it only has to be compared.
  for (const [, code, issuer] of shown.matchAll(/\b([A-Za-z0-9]{1,12}) \((?:issuer )?(G[A-Z2-7]{55})\)/g)) {
    const name = code.toUpperCase();
    const real = CIRCLE[network]?.[name];
    if (name === 'XLM') found.add(`This “${code}” is NOT the native XLM. An account issued it: ${issuer}`);
    else if (real && real !== issuer) found.add(`This “${code}” was NOT issued by Circle. Issuer: ${issuer}`);
  }
  // Other contracts: Circle's assets and XLM are Stellar assets, so a contract that only claims the name is something else.
  for (const { symbol } of display.token_claims ?? []) {
    const known = /usdc|eurc/i.test(symbol) ? 'Circle’s asset' : /xlm/i.test(symbol) ? 'the native XLM' : undefined;
    if (known) found.add(`A contract calls itself “${symbol}” here. It is not ${known}.`);
  }
  if (display.asset && display.function === 'approve' && BigInt(display.raw[2].value) >= PRACTICALLY_UNLIMITED) {
    found.add('This allowance has practically no limit.');
  }
  return [...found];
}
