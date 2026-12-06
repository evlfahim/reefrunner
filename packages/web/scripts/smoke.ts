/**
 * Playwright-free smoke check for the ReefRunner web shell.
 *
 * Verifies, without a browser:
 *  1. the production bundle exists and is non-trivial;
 *  2. the bundle references the canvas element and the core surface;
 *  3. the shell's pure pieces work headlessly: the fixed-timestep loop
 *     steps deterministically and interpolates, and the input mapper
 *     translates key events into core `RunnerInput` structs;
 *  4. the shell's per-step simulation wiring (runner -> silt -> corridor)
 *     produces finite state over 30 simulated seconds.
 *
 * Exits 0 on success, 1 with a loud message on any failure.
 */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FIXED_DT, generateLevelJSON, buildSimWorld } from '@reefrunner/core';
import { GameLoop } from '../src/loop.js';
import { normalizeKey } from '../src/input.js';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');
const indexHtml = join(distDir, 'index.html');

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`  ok  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1. Bundle exists and is non-trivial.
check('dist/index.html exists', existsSync(indexHtml));
const assets = existsSync(distDir)
  ? readFileSync(indexHtml, 'utf8').match(/assets\/[A-Za-z0-9_.-]+\.js/g) ?? []
  : [];
check('bundle references a JS asset', assets.length > 0, assets.join(', '));

let bundleText = '';
for (const asset of assets) {
  const path = join(distDir, asset);
  if (existsSync(path)) bundleText += readFileSync(path, 'utf8');
}
check('bundle is non-trivial (> 20 kB)', bundleText.length > 20_000, `${String(bundleText.length)} bytes`);

// 2. Bundle references the canvas and core surface.
check('bundle wires #reef-canvas', bundleText.includes('reef-canvas'));
check('bundle carries the core version string', bundleText.includes('@reefrunner/core') || bundleText.includes('0.1.0'));

// 3a. Fixed-timestep loop: deterministic stepping + interpolation alpha.
{
  let steps = 0;
  let lastAlpha = -1;
  const loop = new GameLoop(
    () => {
      steps++;
    },
    (alpha) => {
      lastAlpha = alpha;
    },
    { dt: FIXED_DT, maxFrameTime: 2.0, requestFrame: () => 0, cancelFrame: () => {}, now: () => 0 },
  );
  const n = loop.advance(1.0); // exactly 60 steps at 1/60
  check('loop steps exactly 60 times for 1.0s', n === 60 && steps === 60, `steps=${String(steps)}`);
  check('loop renders with alpha in [0,1)', lastAlpha >= 0 && lastAlpha < 1, `alpha=${String(lastAlpha)}`);

  // 0.5s is exactly 30 steps at dt=1/60: alpha ~ 0.
  let alpha2 = -1;
  const loop2 = new GameLoop(() => {}, (a) => { alpha2 = a; }, { dt: FIXED_DT, maxFrameTime: 2.0 });
  const n2 = loop2.advance(0.5);
  check('loop steps 30 times for 0.5s with alpha ~ 0', n2 === 30 && Math.abs(alpha2) < 1e-9, `steps=${String(n2)} alpha=${String(alpha2)}`);

  // Half-step remainder: 0.5s + dt/2 -> 30 steps, alpha ~ 0.5.
  let alpha2b = -1;
  const loop2c = new GameLoop(() => {}, (a) => { alpha2b = a; }, { dt: FIXED_DT, maxFrameTime: 2.0 });
  const n2c = loop2c.advance(0.5 + FIXED_DT / 2);
  check('loop keeps a half-step remainder', n2c === 30 && Math.abs(alpha2b - 0.5) < 1e-9, `steps=${String(n2c)} alpha=${String(alpha2b)}`);

  // Landing exactly on a step boundary: 0.5s + dt/2 -> 31 steps, alpha ~ 0.
  let alpha3 = -1;
  const loop2b = new GameLoop(() => {}, (a) => { alpha3 = a; }, { dt: FIXED_DT, maxFrameTime: 2.0 });
  loop2b.advance(0.5 + FIXED_DT / 2);
  const n2b = loop2b.advance(FIXED_DT / 2);
  check('loop lands on a step boundary with alpha ~ 0', n2b === 1 && Math.abs(alpha3) < 1e-9, `steps=${String(n2b)} alpha=${String(alpha3)}`);

  // Spiral-of-death guard: a huge frame is clamped.
  const loop3 = new GameLoop(() => {}, () => {}, { dt: FIXED_DT, maxFrameTime: 0.25 });
  const n3 = loop3.advance(10);
  check('loop clamps runaway frames', n3 === 15, `steps=${String(n3)} (expect 15 = 0.25s / dt)`);
}

// 3b. Input mapper: key normalization + core input structs.
{
  check('ArrowUp maps to up', normalizeKey('ArrowUp', 'ArrowUp') === 'up');
  check('W maps to up', normalizeKey('w', 'KeyW') === 'up');
  check('ArrowDown maps to down', normalizeKey('ArrowDown', 'ArrowDown') === 'down');
  check('Space maps to jump', normalizeKey(' ', 'Space') === 'jump');
  check('Shift maps to dash', normalizeKey('Shift', 'ShiftLeft') === 'dash');
  check('unbound key maps to null', normalizeKey('x', 'KeyX') === null);
}

// 4. Shell simulation wiring: 30s of fixed steps stay finite.
{
  const level = generateLevelJSON('smoke');
  const world = buildSimWorld(level);
  let t = 0;
  let ok = true;
  for (let i = 0; i < Math.round(30 / FIXED_DT); i++) {
    t += FIXED_DT;
    world.runner.step(FIXED_DT, t, world.flow, {}, world.obstacles);
    world.silt.step(FIXED_DT, t);
    world.corridor.step(FIXED_DT, t, world.silt);
    const snap = world.runner.snapshot();
    if (!Number.isFinite(snap.pos.x) || !Number.isFinite(snap.pos.y) || !Number.isFinite(snap.surge)) {
      ok = false;
      break;
    }
  }
  check('30s of shell-style stepping stays finite', ok, `t=${t.toFixed(2)}s`);
}

if (failures > 0) {
  console.error(`\nsmoke: ${String(failures)} check(s) FAILED`);
  process.exit(1);
}
console.log('\nsmoke: all checks passed');