/**
 * ReefRunner web shell: canvas renderer + fixed-timestep loop with
 * interpolation + keyboard/pointer input mapped to core input structs.
 *
 * Architecture:
 *  - `@reefrunner/core` owns ALL simulation state (flow field, silt,
 *    corridor, runner) and steps at the fixed timestep;
 *  - `GameLoop` (loop.ts) decouples rendering from simulation: exact
 *    FIXED_DT steps, render once per frame with an interpolation alpha;
 *  - `InputMapper` (input.ts) turns DOM events into core `RunnerInput`
 *    structs, queueing edge-triggered verbs so input stays deterministic;
 *  - `ReefRenderer` (render.ts) draws the world with zero binary assets.
 *
 * Readability aids (step 15):
 *  - F toggles the full flow-arrow overlay;
 *  - holding Shift slows the simulation to a quarter speed (slow-mo current
 *    reading) while still dashing;
 *  - V toggles the pre-reroute telegraph pulse (on by default).
 *
 * The pilot policy from the core sim harness drives the runner when nobody
 * is touching the controls, so the reef is always alive to watch; the moment
 * a key or pointer is used, the human takes over.
 *
 * Screenshot mode: `?shot=1` freezes the pilot at a deterministic simulated
 * time (default 12s) with the readability aids forced on, so the manual-check
 * script can capture the same frames every run.
 */

import {
  buildSimWorld,
  longRunPolicy,
  generateLevelJSON,
  coreInfo,
  FIXED_DT,
} from '@reefrunner/core';
import type { LevelJSON, RunnerInput, SimWorld, Vec2 } from '@reefrunner/core';
import { GameLoop } from './loop.js';
import { InputMapper } from './input.js';
import { ReefRenderer } from './render.js';
import { ReefCues } from './audio.js';

/** Seed for the shell run (overridable with ?seed=NAME in the URL). */
const DEFAULT_SEED = 'reef';

/** Slow-mo factor while Shift is held (simulation runs at 1/4 speed). */
export const SLOW_MO_FACTOR = 0.25;

/** Simulated time the screenshot mode freezes at (seconds). */
export const SHOT_FREEZE_T = 12;

// Stamp the core identity into the bundle so the smoke check can verify the
// shell really carries the core surface (and it shows up in devtools).
const CORE = coreInfo();
console.info(`ReefRunner shell — core ${CORE.name}@${CORE.version}, dt=${String(CORE.fixedDt)}s`);

/**
 * The shell session: owns the world, input, renderer and loop. Exported so
 * the smoke check can construct one against stub DOM surfaces.
 */
export class ReefShell {
  readonly level: LevelJSON;
  private worldRef: SimWorld;
  private inputRef: InputMapper;
  private rendererRef: ReefRenderer;

  /** The live simulation world. */
  get world(): SimWorld {
    return this.worldRef;
  }

  /** The live input mapper. */
  get input(): InputMapper {
    return this.inputRef;
  }

  /** The live renderer. */
  get renderer(): ReefRenderer {
    return this.rendererRef;
  }

  readonly loop: GameLoop;

  /** Previous-step runner position (interpolation source). */
  private prevPos: Vec2;
  /** Current-step runner position (interpolation target). */
  private currPos: Vec2;
  private prevVel: Vec2;
  private currVel: Vec2;
  /** Non-permanent doors opened at least once (HUD counter). */
  private doorsFound = new Set<string>();
  /** True once a human has taken control from the pilot. */
  private humanControl = false;
  /** Previous-step up-key state (edge detection for the bubble cue). */
  private prevUpHeld = false;
  /** WebAudio-synthesised cue bank (bubbles, chimes, reroute sweeps). */
  private readonly cues: ReefCues;

  // -- readability aids (step 15) -------------------------------------------
  /** Full flow-arrow overlay (F toggle). */
  private overlayOn = false;
  /** Slow-mo current reading (Shift hold). */
  private slowMoOn = false;
  /** Pre-reroute telegraph pulse (V toggle, on by default). */
  private telegraphOn = true;
  /** Screenshot mode: pilot frozen at a deterministic time, aids forced on. */
  private readonly shotMode: boolean;
  /** Simulated seconds the screenshot mode freezes at. */
  private readonly shotFreezeT: number;

  constructor(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, seed: string) {
    this.level = generateLevelJSON(seed);
    this.worldRef = buildSimWorld(this.level);
    this.shotMode = shotModeFromUrl();
    this.shotFreezeT = shotFreezeTFromUrl();
    this.inputRef = new InputMapper({ window, canvas }, {
      toggleFlowOverlay: () => {
        this.overlayOn = !this.overlayOn;
      },
      setSlowMo: (active: boolean) => {
        this.slowMoOn = active;
      },
      toggleTelegraph: () => {
        this.telegraphOn = !this.telegraphOn;
      },
    });
    this.rendererRef = new ReefRenderer(canvas, ctx, { particleSeed: seed });
    this.cues = new ReefCues();
    this.prevPos = { ...this.worldRef.runner.pos };
    this.currPos = { ...this.worldRef.runner.pos };
    this.prevVel = { ...this.worldRef.runner.vel };
    this.currVel = { ...this.worldRef.runner.vel };

    this.loop = new GameLoop(
      (dt) => {
        this.stepOnce(dt);
      },
      (alpha) => {
        this.renderOnce(alpha);
      },
    );
  }

  /** One fixed simulation step: input -> runner -> silt -> corridor. */
  stepOnce(dt: number = FIXED_DT): void {
    this.prevPos = { ...this.currPos };
    this.prevVel = { ...this.currVel };

    const world = this.worldRef;
    const input = this.inputRef;
    // Human takes over on the first real input; otherwise the pilot swims.
    let stepInput: RunnerInput;
    if (this.humanControl) {
      stepInput = input.sample();
    } else {
      stepInput = longRunPolicy({
        t: world.runner.t + dt,
        step: 0,
        runner: world.runner,
        obstacles: world.obstacles,
      });
      if (input.anyHeld) this.humanControl = true;
    }

    const t = world.runner.t + dt;
    world.runner.step(dt, t, world.flow, stepInput, world.obstacles);
    world.silt.step(dt, t);
    for (const e of world.corridor.step(dt, t, world.silt)) {
      const door = world.level.doors.find((d) => d.id === e.doorId);
      if (!door || door.alwaysOpen) continue;
      if (e.state === 'open') {
        // Door scoured open: shimmer burst + chime cue.
        if (!this.doorsFound.has(door.id)) {
          this.doorsFound.add(door.id);
          this.rendererRef.fireShimmer(door.x, door.y, t);
          this.cues.chime();
        }
      } else {
        // Branch closed behind the runner: light screen shake + reroute cue.
        this.rendererRef.addShake(6);
        this.cues.reroute();
      }
    }
    // Swim-stroke bubble cue on upward input (edge-triggered, not per-step).
    if (this.humanControl && stepInput.up && !this.prevUpHeld) this.cues.bubble();
    this.prevUpHeld = stepInput.up ?? false;

    this.currPos = { ...world.runner.pos };
    this.currVel = { ...world.runner.vel };
  }

  /**
   * Advance the shell by `frameTimeSec` seconds of REAL time, applying the
   * slow-mo factor to the simulated time the loop consumes. Returns the
   * number of fixed steps executed. Exposed so the screenshot script (and
   * tests) can drive the shell deterministically.
   */
  advance(frameTimeSec: number): number {
    const scale = this.slowMoOn ? SLOW_MO_FACTOR : 1;
    return this.loop.advance(frameTimeSec * scale);
  }

  /**
   * Simulate `seconds` of world time in exact fixed steps, bypassing the
   * loop (used by screenshot mode to reach a deterministic freeze time).
   */
  simulate(seconds: number): void {
    const steps = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < steps; i++) this.stepOnce(FIXED_DT);
  }

  /** True while the flow-arrow overlay is drawn. */
  get overlay(): boolean {
    return this.overlayOn;
  }

  /** True while slow-mo is active. */
  get slowMo(): boolean {
    return this.slowMoOn;
  }

  /** True while the telegraph pulse is drawn. */
  get telegraph(): boolean {
    return this.telegraphOn;
  }

  /** Force the readability aids (used by screenshot mode). */
  setAids(aids: { overlay?: boolean; slowMo?: boolean; telegraph?: boolean }): void {
    if (aids.overlay !== undefined) this.overlayOn = aids.overlay;
    if (aids.slowMo !== undefined) this.slowMoOn = aids.slowMo;
    if (aids.telegraph !== undefined) this.telegraphOn = aids.telegraph;
  }

  /**
   * Inject silt densities into the telegraph band for screenshot mode.
   * This forces the first few non-permanent doors to have densities just
   * above the reveal threshold, so the telegraph pulse is visible.
   */
  injectTelegraphState(): void {
    const revealThreshold = this.worldRef.silt.config.revealThreshold;
    const telegraphBand = 0.12;
    // Target density: just inside the telegraph band (above reveal threshold)
    const targetDensity = revealThreshold + telegraphBand * 0.5;
    
    // Inject into the first 3 non-permanent doors
    let injected = 0;
    for (const door of this.worldRef.level.doors) {
      if (door.alwaysOpen) continue;
      if (injected >= 3) break;
      
      // Directly set the density in the silt field
      const densities = this.worldRef.silt['densities'] as Map<string, number>;
      densities.set(door.id, targetDensity);
      injected++;
    }
    
    console.info(`ReefRunner: injected telegraph state into ${String(injected)} doors (density=${targetDensity.toFixed(3)})`);
  }

  /** True when the shell is in screenshot (frozen) mode. */
  get isShotMode(): boolean {
    return this.shotMode;
  }

  /** Simulated seconds the screenshot mode freezes at. */
  get shotFreeze(): number {
    return this.shotFreezeT;
  }

  /** One rendered frame: interpolate the runner, draw everything. */
  renderOnce(alpha = 0): void {
    const runnerPos = lerpVec(this.prevPos, this.currPos, alpha);
    const runnerVel = lerpVec(this.prevVel, this.currVel, alpha);
    const renderer = this.rendererRef;
    renderer.syncSize();
    renderer.draw(this.worldRef, {
      runnerPos,
      runnerVel,
      alpha,
      t: this.worldRef.runner.t,
      doorsFound: this.doorsFound.size,
      overlay: this.overlayOn,
      slowMo: this.slowMoOn,
      telegraph: this.telegraphOn,
    });
  }

  /** Restart the run with a fresh world (same seed). */
  restart(): void {
    const seed = this.level.seed;
    const canvas = this.renderer.canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('ReefShell: 2D context unavailable');
    const fresh = new ReefShell(canvas, ctx, seed);
    // Swap internals onto this instance so the loop keeps running.
    this.replaceWith(fresh);
  }

  private replaceWith(fresh: ReefShell): void {
    // Rebuild in place: adopt the fresh world/input/renderer.
    this.worldRef = fresh.world;
    this.input.dispose();
    this.inputRef = fresh.input;
    this.rendererRef = fresh.renderer;
    this.prevPos = { ...fresh.world.runner.pos };
    this.currPos = { ...fresh.world.runner.pos };
    this.prevVel = { ...fresh.world.runner.vel };
    this.currVel = { ...fresh.world.runner.vel };
    this.doorsFound = new Set();
    this.humanControl = false;
    this.prevUpHeld = false;
  }

  /** Start the loop. */
  start(): void {
    this.loop.start();
  }

  /** Stop the loop and detach input. */
  dispose(): void {
    this.loop.stop();
    this.inputRef.dispose();
  }
}

/** Linear interpolation between two vectors. */
function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Read ?seed=NAME from the URL, falling back to the default seed. */
function seedFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const seed = params.get('seed');
    if (seed !== null && seed.length > 0 && seed.length <= 32) return seed;
  } catch {
    // Non-browser context: fall through to the default.
  }
  return DEFAULT_SEED;
}

/** Read ?shot=1 from the URL: deterministic frozen-frame screenshot mode. */
function shotModeFromUrl(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('shot') === '1';
  } catch {
    return false;
  }
}

/** Read ?shotT=SECONDS from the URL (screenshot freeze time, default 12s). */
function shotFreezeTFromUrl(): number {
  try {
    const raw = new URLSearchParams(window.location.search).get('shotT');
    if (raw !== null) {
      const v = Number.parseFloat(raw);
      if (Number.isFinite(v) && v > 0 && v <= 600) return v;
    }
  } catch {
    // Non-browser context: fall through to the default.
  }
  return SHOT_FREEZE_T;
}

/** Read ?shotAids=NAME from the URL: which aid screenshot mode forces on. */
function shotAidsFromUrl(): 'overlay' | 'slowmo' | 'telegraph' {
  try {
    const aids = new URLSearchParams(window.location.search).get('shotAids');
    if (aids === 'overlay' || aids === 'slowmo' || aids === 'telegraph') return aids;
  } catch {
    // Non-browser context: fall through to the default.
  }
  return 'overlay';
}

/** Boot the shell against the real DOM. Throws loudly if wiring is wrong. */
export function main(): ReefShell {
  const canvas = document.querySelector<HTMLCanvasElement>('#reef-canvas');
  if (!canvas) {
    throw new Error('ReefRunner: #reef-canvas not found');
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('ReefRunner: 2D context unavailable');
  }

  const shell = new ReefShell(canvas, ctx, seedFromUrl());
  window.addEventListener('keydown', (e) => {
    if (e.key === 'r' || e.key === 'R') {
      shell.restart();
    }
  });

  if (shell.isShotMode) {
    // Screenshot mode: force the chosen readability aid on and freeze the
    // pilot at a deterministic simulated time so the manual-check script
    // captures the same frames every run.
    const aid = shotAidsFromUrl();
    shell.setAids({
      overlay: aid === 'overlay',
      slowMo: aid === 'slowmo',
      telegraph: aid !== 'slowmo',
    });
    shell.simulate(shell.shotFreeze);
    
    // For telegraph screenshots, inject synthetic silt densities so the
    // telegraph pulse is actually visible (the natural scour rate is too
    // slow to reach the telegraph band in reasonable time).
    if (aid === 'telegraph') {
      shell.injectTelegraphState();
    }
    
    // One final render at the frozen state (alpha 0: exactly on a step).
    shell.renderOnce(0);
    console.info(`ReefRunner shot mode: frozen at t=${String(shell.shotFreeze)}s, aid=${aid}`);
    return shell;
  }

  shell.start();
  return shell;
}

// Boot when running as the page bundle (Vite injects this module directly).
if (typeof document !== 'undefined' && document.querySelector('#reef-canvas')) {
  main();
}

export { FIXED_DT };