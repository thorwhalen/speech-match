import { defineConfig } from 'tsup';

/** One ESM build: the pure core, the browser helpers (decode, microphone), the model-backed scorer, evaluation (pure), the Node helpers (WAV, sets, model cache) and the CLI. onnxruntime is never bundled. */
export default defineConfig({
  entry: { index: 'src/index.ts', 'browser/index': 'src/browser/index.ts', 'answer/index': 'src/answer/index.ts', 'answer/zh': 'src/answer/zh.ts', 'model/index': 'src/model/index.ts', 'eval/index': 'src/eval/index.ts', 'node/index': 'src/node/index.ts', 'cli/main': 'src/cli/main.ts' },
  format: ['esm'],
  dts: { entry: { index: 'src/index.ts', 'browser/index': 'src/browser/index.ts', 'answer/index': 'src/answer/index.ts', 'answer/zh': 'src/answer/zh.ts', 'model/index': 'src/model/index.ts', 'eval/index': 'src/eval/index.ts', 'node/index': 'src/node/index.ts' } },
  splitting: true,
  treeshake: true,
  clean: false,
  target: 'es2022',
  platform: 'neutral',
  external: [/^node:/, /^onnxruntime-web(\/.*)?$/, 'onnxruntime-node', 'pinyin-pro'],
});
