// The page as it is published, which is not what the development server serves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'vite';

test('the built page holds both views', async () => {
  const output = (await build({ logLevel: 'silent', build: { write: false } })) as { output: { code?: string }[] };
  const code = output.output.map((file) => file.code ?? '').join('');
  assert.match(code, /What you’re asked to sign|What you\\u2019re asked to sign/);
  assert.match(code, /reads nothing from the network/);
});
