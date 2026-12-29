import { defineConfig, type Plugin } from 'vite';

/** Only for the published page: the dev server needs inline styles. Nothing else may be loaded or contacted. */
const policy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      injectTo: 'head-prepend',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: [
          "default-src 'self'",
          "img-src 'self' data:",
          "connect-src 'self' https://soroban-testnet.stellar.org https://horizon-testnet.stellar.org https://mainnet.sorobanrpc.com https://horizon.stellar.org",
          "base-uri 'none'",
          "object-src 'none'",
        ].join('; '),
      },
    },
  ],
};

export default defineConfig({ root: 'web', base: './', plugins: [policy], build: { outDir: '../dist', emptyOutDir: true } });
