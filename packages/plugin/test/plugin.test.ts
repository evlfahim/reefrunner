import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createHeadlessAdapter,
  createReefRunnerPlugin,
  ReefRunnerPlugin,
  FIXED_DT,
  coreInfo,
  CORE_VERSION,
} from '../src/index.js';

/**
 * Step 22: the plugin surface tests.
 *
 *  1. The exported API shape (classes, factories, re-exports) is asserted;
 *  2. Mounting without a canvas fails loudly (and so does mounting a canvas
 *     with no 2D context, and mounting after dispose);
 *  3. The BUILT bundle (`dist/index.js`) can be loaded and stepped
 *     headlessly in Node — proven by spawning a child process that imports
 *     the built file through the package's own `exports` map.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
const DIST_INDEX = join(PKG_ROOT, 'dist', 'index.js');

// ---------------------------------------------------------------------------
// 1. Exported API shape
// ---------------------------------------------------------------------------

describe('exported API shape', () => {
  it('exports the plugin class and both factories as functions', () => {
    expect(typeof ReefRunnerPlugin).toBe('function');
    expect(typeof createReefRunnerPlugin).toBe('function');
    expect(typeof createHeadlessAdapter).toBe('function');
  });

  it('re-exports the core constants and helpers', () => {
    expect(typeof coreInfo).toBe('function');
    expect(typeof CORE_VERSION).toBe('string');
    expect(FIXED_DT).toBeGreaterThan(0);
    expect(Number.isFinite(FIXED_DT)).toBe(true);
  });

  it('createReefRunnerPlugin() returns a plugin with the full host contract', () => {
    const plugin = createReefRunnerPlugin({ seed: 'api-shape' });
    try {
      expect(plugin).toBeInstanceOf(ReefRunnerPlugin);
      expect(typeof plugin.mount).toBe('function');
      expect(typeof plugin.onInput).toBe('function');
      expect(typeof plugin.tick).toBe('function');
      expect(typeof plugin.dispose).toBe('function');
      expect(plugin.config.seed).toBe('api-shape');
      expect(plugin.config.render).toBe(true);
      expect(plugin.level).toBeTruthy();
      expect(plugin.worldRef).toBeTruthy();
      expect(plugin.isMounted).toBe(false);
      expect(plugin.isDisposed).toBe(false);
    } finally {
      plugin.dispose();
    }
  });

  it('createHeadlessAdapter() returns a plugin with render disabled', () => {
    const adapter = createHeadlessAdapter({ seed: 'api-headless' });
    try {
      expect(adapter).toBeInstanceOf(ReefRunnerPlugin);
      expect(adapter.config.render).toBe(false);
      expect(adapter.isMounted).toBe(false);
    } finally {
      adapter.dispose();
    }
  });

  it('rejects invalid configs loudly at construction time', () => {
    expect(() => createReefRunnerPlugin({ seed: '' })).toThrow(/seed must be a non-empty string/);
    expect(() => createReefRunnerPlugin({ flowStrength: 0 })).toThrow(/flowStrength must be > 0/);
    expect(() => createReefRunnerPlugin({ siltRate: -1 })).toThrow(/siltRate must be > 0/);
    expect(() => createReefRunnerPlugin({ difficulty: NaN })).toThrow(/difficulty must be > 0/);
  });
});

// ---------------------------------------------------------------------------
// 2. Mounting without a canvas fails loudly
// ---------------------------------------------------------------------------

describe('mount() failure modes', () => {
  it('mount(null) throws a loud error', () => {
    const plugin = createReefRunnerPlugin({ seed: 'mount-null' });
    try {
      expect(() => { plugin.mount(null); }).toThrow(/mount\(\) requires a canvas element/);
      expect(plugin.isMounted).toBe(false);
    } finally {
      plugin.dispose();
    }
  });

  it('mount(undefined) throws a loud error', () => {
    const plugin = createReefRunnerPlugin({ seed: 'mount-undef' });
    try {
      expect(() => { plugin.mount(undefined); }).toThrow(/mount\(\) requires a canvas element/);
    } finally {
      plugin.dispose();
    }
  });

  it('mount() with no argument at all throws a loud error', () => {
    const plugin = createReefRunnerPlugin({ seed: 'mount-noarg' });
    try {
      expect(() => { plugin.mount(); }).toThrow(/mount\(\) requires a canvas element/);
    } finally {
      plugin.dispose();
    }
  });

  it('mount() on a canvas with no 2D context throws loudly', () => {
    const plugin = createReefRunnerPlugin({ seed: 'mount-noctx' });
    try {
      const fakeCanvas = { getContext: () => null } as unknown as HTMLCanvasElement;
      expect(() => { plugin.mount(fakeCanvas); }).toThrow(/canvas has no 2D context/);
      expect(plugin.isMounted).toBe(false);
    } finally {
      plugin.dispose();
    }
  });

  it('mount() after dispose() throws loudly', () => {
    const plugin = createReefRunnerPlugin({ seed: 'mount-disposed' });
    plugin.dispose();
    expect(plugin.isDisposed).toBe(true);
    expect(() => { plugin.mount(null); }).toThrow(/cannot mount after dispose\(\)/);
  });

  it('tick() after dispose() throws loudly', () => {
    const plugin = createHeadlessAdapter({ seed: 'tick-disposed' });
    plugin.dispose();
    expect(() => plugin.tick(FIXED_DT)).toThrow(/tick\(\) after dispose\(\)/);
  });

  it('tick() rejects non-finite or negative dt loudly', () => {
    const plugin = createHeadlessAdapter({ seed: 'tick-bad-dt' });
    try {
      expect(() => plugin.tick(Number.NaN)).toThrow(/non-negative finite/);
      expect(() => plugin.tick(-1)).toThrow(/non-negative finite/);
      expect(() => plugin.tick(Number.POSITIVE_INFINITY)).toThrow(/non-negative finite/);
    } finally {
      plugin.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 3. The built bundle loads and steps headlessly in Node
// ---------------------------------------------------------------------------

describe('built bundle (dist/index.js)', () => {
  it('has been built (dist/index.js exists)', () => {
    expect(existsSync(DIST_INDEX), `missing ${DIST_INDEX} — run \`npm run build:plugin\``).toBe(
      true,
    );
  });

  it('loads and steps headlessly in a child Node process via the package exports map', () => {
    // The child script imports the built bundle through the workspace
    // package name (resolved via node_modules/@reefrunner/plugin -> exports
    // map -> dist/index.js), steps the headless adapter, and prints JSON.
    const childScript = `
      import { createHeadlessAdapter, FIXED_DT } from '@reefrunner/plugin';
      const adapter = createHeadlessAdapter({ seed: 'bundle-step', siltRate: 1.5 });
      let steps = 0;
      for (let i = 0; i < 120; i++) steps += adapter.tick(FIXED_DT);
      const snap = adapter.worldRef.runner.snapshot();
      const finite =
        Number.isFinite(snap.pos.x) &&
        Number.isFinite(snap.pos.y) &&
        Number.isFinite(snap.vel.x) &&
        Number.isFinite(snap.vel.y) &&
        Number.isFinite(snap.surge);
      adapter.dispose();
      console.log(JSON.stringify({ steps, finite, alive: snap.alive, t: snap.t }));
    `;
    const out = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', childScript],
      { cwd: PKG_ROOT, encoding: 'utf-8', timeout: 60_000 },
    );
    const parsed = JSON.parse(out.trim()) as {
      steps: number;
      finite: boolean;
      alive: boolean;
      t: number;
    };
    expect(parsed.steps).toBe(120);
    expect(parsed.finite).toBe(true);
    // The live current can shove the runner into coral, ending the run
    // early (deaths are legitimate gameplay — see sim.test.ts, where t
    // freezes at the moment of death). So t must be finite and within the
    // horizon; it equals the full horizon exactly when the runner survived.
    expect(Number.isFinite(parsed.t)).toBe(true);
    expect(parsed.t).toBeLessThanOrEqual(120 * FIXED_DT + 1e-9);
    if (parsed.alive) {
      expect(parsed.t).toBeCloseTo(120 * FIXED_DT, 6);
    } else {
      expect(parsed.t).toBeLessThan(120 * FIXED_DT);
    }
  });

  it('the built bundle exposes the same API shape as the source module', () => {
    const require = createRequire(join(PKG_ROOT, 'package.json'));
    const built = require(DIST_INDEX) as Record<string, unknown>;
    expect(typeof built['ReefRunnerPlugin']).toBe('function');
    expect(typeof built['createReefRunnerPlugin']).toBe('function');
    expect(typeof built['createHeadlessAdapter']).toBe('function');
    expect(typeof built['coreInfo']).toBe('function');
    expect(typeof built['CORE_VERSION']).toBe('string');
    expect(typeof built['FIXED_DT']).toBe('number');
  });
});