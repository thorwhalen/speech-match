/**
 * Browser smoke test for `speech-match/model` (dev tooling; the `browser-smoke` workflow runs it in CI).
 * Bundles tests/browser/page.ts as a consumer's bundler would (esbuild, ESM, code splitting), serves
 * it from localhost with the model files from the Node model cache (`~/.cache/speech-match/models`,
 * filled by any `--scorer model` run, or by `--fetch-models`) behind the same paths as the Hugging Face Hub, and drives
 * headless Chromium: load the Japanese model, score a clip, reload and check the model now comes
 * from the browser's Cache API, for the package's default runtime (onnxruntime-web's CPU-only build)
 * and onnxruntime-web's full build; --isolated serves the page cross-origin isolated (threads). Prints a JSON
 * report; exits non-zero when a check fails.
 *
 * usage: node scripts/browser-smoke.mjs [clip.wav] [--text カメラ] [--isolated] [--fetch-models] [--no-verdict]
 *   CHROMIUM=/path/to/chrome   (default: the newest Playwright Chromium in its cache)
 *   BROWSER=webkit|firefox     (Playwright's WebKit or Firefox build, from its cache)
 *   EPHEMERAL=1                (profiles in memory, like a private window, instead of on disk)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium, firefox, webkit } from 'playwright-core';

const root = new URL('..', import.meta.url).pathname;
const { values, positionals } = parseArgs({ allowPositionals: true, options: { text: { type: 'string', default: 'カメラ' }, isolated: { type: 'boolean', default: false }, 'fetch-models': { type: 'boolean', default: false }, 'no-verdict': { type: 'boolean', default: false } } });
const cacheDir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'speech-match', 'models');

// --fetch-models: download the Japanese model into the cache first when it is not there (CI; needs `npm run build`).
if (values['fetch-models']) {
  const dist = (p) => import(pathToFileURL(join(root, p)).href).catch(() => {
    throw new Error(`--fetch-models needs the built package (${p}): run \`npm run build\` first`);
  });
  const { folderCache } = await dist('dist/node/index.js');
  const { JA_HUBERT, modelUrl } = await dist('dist/model/index.js');
  await folderCache(cacheDir)(modelUrl(JA_HUBERT), { spec: JA_HUBERT });
}

// The clip: given, or the evaluation set's, or said now by the Mac's Japanese voice. Elsewhere (no `say`),
// a synthesised stand-in: every check runs but the verdict (did the right word pass), which needs speech.
let verdict = !values['no-verdict'];
if (positionals[0] && !existsSync(positionals[0])) throw new Error(`no clip at ${positionals[0]}`);
let wav = positionals[0] ?? join(homedir(), '.local/share/speech-match/sets/tts-macos-v3/ja/kyoko/kamera.wav');
if (!existsSync(wav)) {
  wav = join(mkdtempSync(join(tmpdir(), 'sm-smoke-wav-')), 'clip.wav');
  if (process.platform === 'darwin') execFileSync('say', ['-v', 'Kyoko', '--file-format=WAVE', '--data-format=LEI16@16000', '-o', wav, values.text]);
  else {
    writeFileSync(wav, standInClip());
    verdict = false;
  }
}

/** One second of a voiced, vowel-like tone (16-bit 16 kHz mono WAV): something for the model to run on, not a word. */
function standInClip(rate = 16000) {
  const n = rate;
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t / 0.05, (1 - t) / 0.05);
    const v = env * (0.4 * Math.sin(2 * Math.PI * 140 * t) + 0.3 * Math.sin(2 * Math.PI * 700 * t) + 0.2 * Math.sin(2 * Math.PI * 1200 * t));
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Bundle the page as a consumer would. esbuild leaves the runtime's `new URL('<file>.wasm', import.meta.url)`
// alone (Vite emits the file; esbuild does not), so the .wasm files are copied next to the chunks, as an
// esbuild user must do.
const temp = [];
const tempDir = (prefix) => (temp.push(mkdtempSync(join(tmpdir(), prefix))), temp[temp.length - 1]);
const out = tempDir('sm-smoke-');
await build({ entryPoints: [join(root, 'tests/browser/page.ts')], bundle: true, splitting: true, format: 'esm', platform: 'browser', target: 'es2022', outdir: out, logLevel: 'error' });
const ortDist = join(root, 'node_modules/onnxruntime-web/dist');
for (const f of readdirSync(ortDist)) if (f.endsWith('.wasm')) copyFileSync(join(ortDist, f), join(out, f));
writeFileSync(join(out, 'index.html'), '<!doctype html><meta charset="utf-8"><title>speech-match smoke</title><script type="module" src="./page.js"></script>');

// Static files, plus /hub/<repo>/resolve/<revision>/<file> from the model cache (the spec names map repos to folders).
const specs = { 'air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX': 'japanese-hubert-phoneme-ctc', 'anyspeech/zipa-small-crctc-500k': 'zipa-small-crctc' };
const served = [];
/** `rel` inside `base`, or null (no way out of the served folders). */
const inside = (base, rel) => {
  const f = resolve(base, rel);
  return f === resolve(base) || f.startsWith(resolve(base) + sep) ? f : null;
};
const server = createServer((req, res) => {
  let url;
  try {
    url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return void (res.writeHead(400), res.end());
  }
  let file;
  const hub = url.match(/^\/hub\/([^/]+\/[^/]+)\/resolve\/([0-9a-f]+)\/(.+)$/);
  if (hub) file = specs[hub[1]] ? inside(join(cacheDir, specs[hub[1]], hub[2]), hub[3]) : null;
  else if (url === '/clip.wav') file = wav;
  else file = inside(out, url === '/' ? 'index.html' : url.slice(1));
  if (!file || !existsSync(file) || !statSync(file).isFile()) return void (res.writeHead(404), res.end());
  served.push({ url, bytes: statSync(file).size });
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.wav': 'audio/wav' }[extname(file)] ?? 'application/octet-stream';
  // --isolated: the two headers that make a page cross-origin isolated, so onnxruntime can use threads.
  const isolation = values.isolated ? { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' } : {};
  // no-store: a model the page did not fetch over the network must have come from the Cache API, not the HTTP cache.
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...isolation });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://localhost:${server.address().port}`;

// Playwright's browser cache (PLAYWRIGHT_BROWSERS_PATH, else its per-OS default) and the newest headless Chromium in it.
const cached = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright') : process.platform === 'win32' ? join(homedir(), 'AppData/Local/ms-playwright') : join(homedir(), '.cache/ms-playwright'));
const shellDir = { darwin: process.arch === 'arm64' ? 'chrome-headless-shell-mac-arm64' : 'chrome-headless-shell-mac-x64', linux: 'chrome-headless-shell-linux64', win32: 'chrome-headless-shell-win64' }[process.platform];
const shellBin = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
const newest = existsSync(cached) ? readdirSync(cached).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0] : undefined;
const executablePath = process.env.CHROMIUM ?? (newest && shellDir ? join(cached, newest, shellDir, shellBin) : undefined);
const ENGINES = { webkit, firefox };
const browser = ENGINES[process.env.BROWSER] ? await ENGINES[process.env.BROWSER].launch({ headless: true }) : await chromium.launch({ headless: true, ...(executablePath && existsSync(executablePath) ? { executablePath } : {}) });

const report = { verdict, engine: ENGINES[process.env.BROWSER] ? process.env.BROWSER : 'chromium', ephemeral: !!process.env.EPHEMERAL, browser: browser.version(), isolated: values.isolated, clip: wav.replace(homedir(), '~'), runs: [], failures: [] };
const fail = (m) => report.failures.push(m);
for (const runtime of ['default', 'all']) {
  // A fresh profile (empty Cache API), on disk like a normal browser's; EPHEMERAL=1 keeps it in memory, like a
  // private window (where WebKit drops the Cache API on reload, so the model downloads on every visit).
  const engine = ENGINES[process.env.BROWSER] ?? chromium;
  const context = !process.env.EPHEMERAL ? await engine.launchPersistentContext(tempDir('sm-smoke-profile-'), { headless: true, ...(engine === chromium && executablePath && existsSync(executablePath) ? { executablePath } : {}) }) : await browser.newContext();
  const page = context.pages()[0] ?? (await context.newPage());
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  for (const visit of ['first', 'reload']) {
    served.length = 0;
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => typeof window.smoke === 'function');
    const r = await page.evaluate((a) => window.smoke(a), { host: `${origin}/hub`, wavUrl: `${origin}/clip.wav`, text: values.text, runtime });
    const model = served.filter((s) => s.url.startsWith('/hub/'));
    const wasm = served.filter((s) => s.url.endsWith('.wasm'));
    report.runs.push({ runtime, visit, ...r, modelFetches: model.length, wasm: wasm.map((w) => `${w.url.slice(1)} (${(w.bytes / 1e6).toFixed(1)} MB)`) });
    if (verdict && !r.pass) fail(`${runtime}/${visit}: the right word did not pass (score ${r.score})`);
    if (!Number.isFinite(r.score)) fail(`${runtime}/${visit}: no score (${r.score})`);
    if (visit === 'first' && model.length !== 1) fail(`${runtime}/first: expected one model download, saw ${model.length}`);
    if (visit === 'first' && r.cachedEntries < 1) fail(`${runtime}/first: the model is not in the Cache API (${r.cachedEntries} entries)`);
    // A private-window WebKit profile keeps the Cache API in memory only: a second download there is expected.
    const privateWebkit = process.env.EPHEMERAL && process.env.BROWSER === 'webkit';
    if (visit === 'reload' && model.length !== 0 && !privateWebkit) fail(`${runtime}/reload: the model was downloaded again (${model.length}); the Cache API did not serve it`);
    // The package's default runtime is the CPU-only build: its 14.8 MB file, never the 29.5 MB WebGPU one.
    if (runtime === 'default' && visit === 'first' && !wasm.some((w) => w.url === '/ort-wasm-simd-threaded.wasm')) fail(`default/first: expected the CPU-only runtime's ort-wasm-simd-threaded.wasm, got ${wasm.map((w) => w.url).join(', ') || 'none'}`);
  }
  if (errors.length) fail(`${runtime}: page errors: ${errors.join(' | ')}`);
  await context.close();
}
await browser.close();
server.close();
for (const d of temp) rmSync(d, { recursive: true, force: true }); // this run's bundle and browser profiles
console.log(JSON.stringify(report, null, 1));
process.exit(report.failures.length ? 1 : 0);
