/**
 * @reefrunner/plugin — the host-agnostic adapter for ReefRunner.
 *
 * The plugin contract (from the plan):
 *  - `mount(canvasEl)`  — attach to a host canvas and start rendering;
 *  - `onInput(event)`   — forward host key/pointer events into the sim;
 *  - `tick(dt)`         — advance the world by `dt` seconds of real time;
 *  - `dispose()`        — detach everything and release the host.
 *
 * The adapter is deliberately thin: ALL simulation state lives in
 * `@reefrunner/core` (pure, DOM-free, deterministic). This module only
 * wires the host contract to the core world, plus a minimal Canvas2D
 * renderer so any host that can supply a canvas gets a playable reef.
 *
 * Two entry points:
 *  - `createReefRunnerPlugin(config)` — canvas-backed plugin;
 *  - `createHeadlessAdapter(config)`  — no canvas, driven by a bot/CI.
 *
 * Both share the same `ReefRunnerPlugin` class; the headless adapter is
 * the same class with `render: false` and a null renderer.
 */

import {
  buildSimWorld,
  generateLevelJSON,
  longRunPolicy,
  FIXED_DT,
} from '@reefrunner/core';
import type {
  LevelJSON,
  RunnerInput,
  SimWorld,
  Vec2,
} from '@reefrunner/core';

export { coreInfo, CORE_VERSION, FIXED_DT } from '@reefrunner/core';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Plugin configuration (mirrors `manifest.json` config keys). */
export interface ReefRunnerPluginConfig {
  /** Seed for the level generator. Default `'reef-1'`. */
  seed?: string;
  /** Curl-noise strength multiplier. Default 1.0. */
  flowStrength?: number;
  /** Silt scoured per unit of flow speed per second. Default 1.0. */
  siltRate?: number;
  /** Difficulty curve multiplier. Default 1.0. */
  difficulty?: number;
  /** Render the reef on the canvas. Default true. */
  render?: boolean;
  /** Canvas element to render into (required when `render` is true). */
  canvas?: HTMLCanvasElement;
}

/** Resolved plugin configuration. */
export interface ResolvedPluginConfig {
  seed: string;
  flowStrength: number;
  siltRate: number;
  difficulty: number;
  render: boolean;
}

/** Resolve a partial config into a full one, validating loudly. */
function resolveConfig(config: ReefRunnerPluginConfig = {}): ResolvedPluginConfig {
  const seed = config.seed ?? 'reef-1';
  const flowStrength = config.flowStrength ?? 1.0;
  const siltRate = config.siltRate ?? 1.0;
  const difficulty = config.difficulty ?? 1.0;
  const render = config.render ?? true;

  if (typeof seed !== 'string' || seed.length === 0) {
    throw new Error('ReefRunnerPlugin: seed must be a non-empty string');
  }
  if (!Number.isFinite(flowStrength) || flowStrength <= 0) {
    throw new Error(`ReefRunnerPlugin: flowStrength must be > 0, got ${String(flowStrength)}`);
  }
  if (!Number.isFinite(siltRate) || siltRate <= 0) {
    throw new Error(`ReefRunnerPlugin: siltRate must be > 0, got ${String(siltRate)}`);
  }
  if (!Number.isFinite(difficulty) || difficulty <= 0) {
    throw new Error(`ReefRunnerPlugin: difficulty must be > 0, got ${String(difficulty)}`);
  }
  return { seed, flowStrength, siltRate, difficulty, render };
}

// ---------------------------------------------------------------------------
// Input event shape (host-agnostic)
// ---------------------------------------------------------------------------

/** A host input event forwarded via `onInput`. */
export interface PluginInputEvent {
  /** Event type: 'keydown', 'keyup', 'pointerdown', 'pointerup'. */
  type: string;
  /** Key name (for keyboard events). */
  key?: string;
  /** Physical key code (for keyboard events). */
  code?: string;
  /** Whether the key is a repeat (keyboard events). */
  repeat?: boolean;
}

/** Normalize a host key event to a verb. Returns null for unbound keys. */
function normalizeKey(key: string, code: string): 'up' | 'down' | 'jump' | 'dash' | null {
  switch (key) {
    case 'ArrowUp':
    case 'w':
    case 'W':
      return 'up';
    case 'ArrowDown':
    case 's':
    case 'S':
      return 'down';
    case ' ':
      return 'jump';
    case 'Shift':
      return 'dash';
    default:
      break;
  }
  if (code === 'KeyW') return 'up';
  if (code === 'KeyS') return 'down';
  if (code === 'Space') return 'jump';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'dash';
  return null;
}

// ---------------------------------------------------------------------------
// The plugin class
// ---------------------------------------------------------------------------

/**
 * The ReefRunner plugin: a thin host adapter over the deterministic core.
 *
 * Lifecycle:
 *  1. `createReefRunnerPlugin(config)` — build the world from the config;
 *  2. `mount(canvasEl)` — attach to a canvas and start rendering;
 *  3. `onInput(event)` — forward host events (optional; headless mode
 *     uses the built-in pilot policy instead);
 *  4. `tick(dt)` — advance the world by `dt` seconds of real time;
 *  5. `dispose()` — detach everything.
 *
 * The class is safe to construct without a canvas (headless mode); in that
 * case `mount()` is a no-op and `tick()` drives the world directly.
 */
export class ReefRunnerPlugin {
  readonly config: ResolvedPluginConfig;
  readonly level: LevelJSON;
  private world: SimWorld;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private mounted = false;
  private disposed = false;

  /** Held verbs (from `onInput`). */
  private readonly held = new Set<string>();
  /** Queued edge-triggered presses (jump/dash), drained one per step. */
  private readonly edgeQueue: ('jump' | 'dash')[] = [];
  /** True once a human has taken control from the pilot. */
  private humanControl = false;

  constructor(config: ReefRunnerPluginConfig = {}) {
    this.config = resolveConfig(config);
    this.level = generateLevelJSON(this.config.seed, {
      flow: { flowStrength: this.config.flowStrength },
      silt: { scourRate: this.config.siltRate },
    });
    this.world = buildSimWorld(this.level);
  }

  /** The live simulation world (read-only for hosts). */
  get worldRef(): SimWorld {
    return this.world;
  }

  /** True while the plugin is mounted on a canvas. */
  get isMounted(): boolean {
    return this.mounted;
  }

  /** True after `dispose()` has been called. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Mount the plugin on a host canvas. Throws loudly if the canvas is
   * missing or has no 2D context. Idempotent: mounting twice is a no-op.
   */
  mount(canvasEl: HTMLCanvasElement | null | undefined): void {
    if (this.disposed) {
      throw new Error('ReefRunnerPlugin: cannot mount after dispose()');
    }
    if (this.mounted) return;
    if (!canvasEl) {
      // Missing canvas fails loudly, even in headless mode: a host that
      // calls mount() expects a canvas-backed plugin.
      throw new Error('ReefRunnerPlugin: mount() requires a canvas element');
    }
    if (!this.config.render) return; // headless mode: mount is a no-op
    const ctx = canvasEl.getContext('2d');
    if (!ctx) {
      throw new Error('ReefRunnerPlugin: canvas has no 2D context');
    }
    this.canvas = canvasEl;
    this.ctx = ctx;
    this.mounted = true;
  }

  /**
   * Forward a host input event. Keyboard events are normalized to verbs;
   * pointer events are treated as jump (down) / release (up).
   */
  onInput(event: PluginInputEvent): void {
    if (this.disposed) return;
    if (event.type === 'keydown') {
      if (event.repeat) return;
      const key = normalizeKey(event.key ?? '', event.code ?? '');
      if (key === null) return;
      this.held.add(key);
      if (key === 'jump') this.edgeQueue.push('jump');
      if (key === 'dash') this.edgeQueue.push('dash');
      this.humanControl = true;
    } else if (event.type === 'keyup') {
      const key = normalizeKey(event.key ?? '', event.code ?? '');
      if (key !== null) this.held.delete(key);
    } else if (event.type === 'pointerdown') {
      this.edgeQueue.push('jump');
      this.humanControl = true;
    } else if (event.type === 'pointerup') {
      // Pointer release: nothing to do (held verbs are keyboard-only).
    }
  }

  /**
   * Advance the world by `dt` seconds of real time. Runs as many fixed
   * steps as the accumulator allows, then renders once (if mounted).
   *
   * Returns the number of fixed steps executed.
   */
  tick(dt: number): number {
    if (this.disposed) {
      throw new Error('ReefRunnerPlugin: tick() after dispose()');
    }
    if (!Number.isFinite(dt) || dt < 0) {
      throw new Error(`ReefRunnerPlugin: tick() dt must be a non-negative finite number, got ${String(dt)}`);
    }
    // Simple accumulator: run floor(dt / FIXED_DT) steps, capped at 4 to
    // avoid spiral-of-death on slow hosts.
    const maxSteps = 4;
    const steps = Math.min(maxSteps, Math.floor(dt / FIXED_DT));
    for (let i = 0; i < steps; i++) {
      this.stepOnce();
    }
    if (this.mounted && this.ctx) {
      this.renderOnce();
    }
    return steps;
  }

  /** One fixed simulation step: input -> runner -> silt -> corridor. */
  private stepOnce(): void {
    const world = this.world;
    let stepInput: RunnerInput;
    if (this.humanControl) {
      stepInput = this.sampleInput();
    } else {
      stepInput = longRunPolicy({
        t: world.runner.t + FIXED_DT,
        step: 0,
        runner: world.runner,
        obstacles: world.obstacles,
      });
    }
    const t = world.runner.t + FIXED_DT;
    world.runner.step(FIXED_DT, t, world.flow, stepInput, world.obstacles);
    world.silt.step(FIXED_DT, t);
    world.corridor.step(FIXED_DT, t, world.silt);
  }

  /** Drain the input queue into a core `RunnerInput` struct. */
  private sampleInput(): RunnerInput {
    const input: RunnerInput = {};
    if (this.held.has('up')) input.up = true;
    if (this.held.has('down')) input.down = true;
    const jump = this.edgeQueue.indexOf('jump');
    if (jump !== -1) {
      input.jump = true;
      this.edgeQueue.splice(jump, 1);
    }
    const dash = this.edgeQueue.indexOf('dash');
    if (dash !== -1) {
      input.dash = true;
      this.edgeQueue.splice(dash, 1);
    }
    return input;
  }

  /** Render one frame (minimal Canvas2D: water + runner + surge ring). */
  private renderOnce(): void {
    if (!this.canvas || !this.ctx) return;
    const g = this.ctx;
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 600;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;

    // Water gradient.
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#06283d');
    grad.addColorStop(0.6, '#041a2b');
    grad.addColorStop(1, '#020e18');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    // Runner (simple circle + surge ring).
    const snap = this.world.runner.snapshot();
    const cx = w * 0.35;
    const cy = h * 0.5;
    const r = this.world.runner.config.radius;
    g.fillStyle = this.world.runner.alive ? '#ff8f6b' : '#6b7280';
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = snap.surge >= this.world.runner.config.coralSurgeCost ? '#7ef0c1' : '#f0c97e';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, cy, r + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * snap.surge);
    g.stroke();
  }

  /** Detach everything and release the host. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mounted = false;
    this.canvas = null;
    this.ctx = null;
    this.held.clear();
    this.edgeQueue.length = 0;
  }
}

// ---------------------------------------------------------------------------
// Factory functions
// ---------------------------------------------------------------------------

/**
 * Create a canvas-backed ReefRunner plugin. The host must supply a canvas
 * via `config.canvas` or call `mount(canvasEl)` after construction.
 */
export function createReefRunnerPlugin(config: ReefRunnerPluginConfig = {}): ReefRunnerPlugin {
  const plugin = new ReefRunnerPlugin({ ...config, render: true });
  if (config.canvas) {
    plugin.mount(config.canvas);
  }
  return plugin;
}

/**
 * Create a headless ReefRunner adapter: no canvas, no rendering, driven by
 * the built-in pilot policy (or by `onInput` if the host forwards events).
 *
 * Use this for CI, bots, or any host that wants the simulation without a
 * renderer.
 */
export function createHeadlessAdapter(config: ReefRunnerPluginConfig = {}): ReefRunnerPlugin {
  return new ReefRunnerPlugin({ ...config, render: false });
}

// ---------------------------------------------------------------------------
// Re-exports for convenience
// ---------------------------------------------------------------------------

export type { LevelJSON, RunnerInput, SimWorld, Vec2 };