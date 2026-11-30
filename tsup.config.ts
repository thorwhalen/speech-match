import { defineConfig } from 'tsup';

/** One ESM build: the pure core, the browser helpers (decode, microphone), and the Node CLI. */
export default defineConfig({
  entry: { index: 'src/index.ts', 'browser/index': 'src/browser/index.ts', 'cli/main': 'src/cli/main.ts' },
  format: ['esm'],
  dts: { entry: { index: 'src/index.ts', 'browser/index': 'src/browser/index.ts' } },
  splitting: true,
  treeshake: true,
  clean: false,
  target: 'es2022',
  platform: 'neutral',
  external: [/^node:/],
});
