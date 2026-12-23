// The command line in one file, for CI: release/flint-cli.mjs (needs only Node).
import { build } from 'vite'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
await build({
  root, configFile: false, logLevel: 'warn', publicDir: false,
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: true, target: 'node22', outDir: 'release', emptyOutDir: false, copyPublicDir: false, minify: true,
    rollupOptions: { input: { 'flint-cli': root + 'scripts/cli-entry.mjs' }, output: { entryFileNames: '[name].mjs', codeSplitting: false, banner: '#!/usr/bin/env node' } },
  },
})
