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
 * The pilot policy from the core sim harness drives the runner when nobody
 * is touching the controls, so the reef is always alive to watch; the moment
 * a key or pointer is used, the human takes over.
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

/** Seed for the shell run (overridable with ?seed=NAME in the URL). */
const DEFAULT_SEED = 'reef';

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

  constructor(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, seed: string) {
    this.level = generateLevelJSON(seed);
    this.worldRef = buildSimWorld(this.level);
    this.inputRef = new InputMapper({ window, canvas });
    this.rendererRef = new ReefRenderer(canvas, ctx);
    this.prevPos = { ...this.worldRef.runner.pos };
    this.currPos = { ...this.worldRef.runner.pos };
    this.prevVel = { ...this.worldRef.runner.vel };
    this.currVel = { ...this.worldRef.runner.vel };

    this.loop = new GameLoop(
      (dt) => {
        this.stepOnce(dt);
      },
      (alpha) => {
        this.render(alpha);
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
      if (door && !door.alwaysOpen && e.state === 'open') this.doorsFound.add(door.id);
    }

    this.currPos = { ...world.runner.pos };
    this.currVel = { ...world.runner.vel };
  }

  /** One rendered frame: interpolate the runner, draw everything. */
  private render(alpha: number): void {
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
  shell.start();
  return shell;
}

// Boot when running as the page bundle (Vite injects this module directly).
if (typeof document !== 'undefined' && document.querySelector('#reef-canvas')) {
  main();
}

export { FIXED_DT };