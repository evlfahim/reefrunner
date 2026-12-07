/**
 * Manual-check script for the step-15 readability aids: launches headless
 * Chromium against the built web shell and screenshots three frames into
 * `docs/`:
 *
 *  1. `docs/shot-1-flow-overlay.png` — the flow-arrow overlay (F) on;
 *  2. `docs/shot-2-slow-mo.png` — slow-mo current reading (Shift hold) on;
 *  3. `docs/shot-3-telegraph.png` — the pre-reroute telegraph pulse (V) on.
 *
 * The shell has a deterministic screenshot mode (`?shot=1`): the pilot is
 * simulated to an exact freeze time (`shotT` seconds) with the readability
 * aids forced on (`shotAids=overlay|slowmo|telegraph`), so the same frames
 * are captured on every run.
 *
 * Usage: `npm run screenshots` (from the repo root or packages/web).
 * Requires `npm run build` to have produced `packages/web/dist` first, and a
 * Chromium binary (auto-detected: CHROME_PATH, /usr/bin/chromium,
 * chromium-browser, google-chrome).
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');
const docsDir = join(here, '..', '..', '..', 'docs');

/** The three frames to capture: [query suffix, output file]. */
const SHOTS: [string, string][] = [
  ['shotT=4&shotAids=overlay', 'shot-1-flow-overlay.png'],
  ['shotT=8&shotAids=slowmo', 'shot-2-slow-mo.png'],
  ['shotT=12&shotAids=telegraph', 'shot-3-telegraph.png'],
];

function fail(msg: string): never {
  console.error(`screenshots: ${msg}`);
  process.exit(1);
}

/** Find a Chromium binary, or fail loudly with instructions. */
function findChrome(): string {
  const candidates = [
    process.env['CHROME_PATH'],
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter((c): c is string => Boolean(c));
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  fail('no Chromium binary found (set CHROME_PATH or install chromium)');
}

/** Minimal static file server for the built bundle. */
function serveDist(port: number): { url: string; close: () => void } {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
  };
  const server = createServer((req, res) => {
    void (async () => {
      try {
        // Strip the query string FIRST: `/?shot=1` must map to index.html,
        // not to the dist directory itself.
        const raw = req.url ?? '/';
        const qmark = raw.indexOf('?');
        const pathPart = qmark === -1 ? raw : raw.slice(0, qmark);
        const clean = pathPart === '/' || pathPart === '' ? 'index.html' : pathPart.replace(/^\//, '');
        const file = join(distDir, clean);
        if (!file.startsWith(distDir)) {
          res.writeHead(403).end();
          return;
        }
        const body = await readFile(file);
        const ext = clean.slice(clean.lastIndexOf('.'));
        res.writeHead(200, { 'Content-Type': types[ext] ?? 'application/octet-stream' }).end(body);
      } catch {
        res.writeHead(404).end('not found');
      }
    })();
  });
  server.listen(port, '127.0.0.1');
  return {
    url: `http://127.0.0.1:${String(port)}`,
    close: () => server.close(),
  };
}

/** Capture a single screenshot of one URL with headless Chromium. */
function captureShot(chrome: string, url: string, outPath: string, profileDir: string): Promise<void> {
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-infobars',
    '--disable-features=TranslateUI',
    '--disable-component-update',
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,720',
    '--hide-scrollbars',
    '--virtual-time-budget=8000',
    `--screenshot=${outPath}`,
    url,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0 && existsSync(outPath)) resolve();
      else reject(new Error(`chromium exited with code ${String(code)} for ${url}`));
    });
  });
}

async function main(): Promise<void> {
  if (!existsSync(join(distDir, 'index.html'))) {
    fail('packages/web/dist/index.html missing — run `npm run build` first');
  }
  const chrome = findChrome();
  mkdirSync(docsDir, { recursive: true });
  const profileDir = mkdtempSync(join(tmpdir(), 'reef-shots-'));
  const server = serveDist(5199);
  try {
    for (const [query, file] of SHOTS) {
      const url = `${server.url}/?shot=1&${query}`;
      const out = join(docsDir, file);
      await captureShot(chrome, url, out, profileDir);
      console.log(`  ok  ${file} <- ${url}`);
    }
  } finally {
    server.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
  console.log(`screenshots: wrote ${String(SHOTS.length)} frames to docs/`);
}

await main();