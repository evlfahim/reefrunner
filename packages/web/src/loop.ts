/**
 * The fixed-timestep loop with render interpolation.
 *
 * The simulation always advances in exact FIXED_DT steps (the core's
 * deterministic timestep), while rendering happens once per animation frame
 * at whatever rate the display runs. Between steps the renderer receives an
 * interpolation alpha in [0, 1) so it can draw the runner between its
 * previous and current positions — smooth motion at any refresh rate, with
 * the simulation itself staying byte-identical to the headless harness.
 *
 * A spiral-of-death guard caps the number of catch-up steps per frame; if
 * the tab was backgrounded for longer than `maxFrameTime`, the backlog is
 * dropped instead of simulated (the world would be unwatchable anyway).
 */

import { FIXED_DT } from '@reefrunner/core';

/** What the loop calls each fixed step. */
export type StepFn = (dt: number) => void;

/** What the loop calls once per rendered frame. */
export type RenderFn = (alpha: number) => void;

/** Options for the loop. */
export interface GameLoopOptions {
  /** Fixed timestep in seconds. Defaults to the core FIXED_DT. */
  dt?: number;
  /** Max seconds of real time a single frame may consume. Default 0.25. */
  maxFrameTime?: number;
  /** Frame scheduler (defaults to requestAnimationFrame). */
  requestFrame?: (cb: (nowMs: number) => void) => number;
  /** Frame canceller (defaults to cancelAnimationFrame). */
  cancelFrame?: (handle: number) => void;
  /** Clock in milliseconds (defaults to performance.now). */
  now?: () => number;
}

/**
 * A fixed-timestep loop. Start with `start()`, stop with `stop()`.
 *
 * `advance(frameTimeSec)` is exposed separately so tests (and headless
 * harnesses) can drive the loop deterministically without a display.
 */
export class GameLoop {
  readonly dt: number;
  private readonly maxFrameTime: number;
  private readonly requestFrame: (cb: (nowMs: number) => void) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly now: () => number;

  private readonly stepFn: StepFn;
  private readonly renderFn: RenderFn;

  private running = false;
  private frameHandle: number | null = null;
  private lastTimeMs = 0;
  /** Total simulated time (seconds), kept as an exact multiple of dt. */
  private simulated = 0;
  /** Steps executed since start (diagnostics/tests). */
  private steps = 0;

  constructor(stepFn: StepFn, renderFn: RenderFn, options: GameLoopOptions = {}) {
    const dt = options.dt ?? FIXED_DT;
    if (!Number.isFinite(dt) || dt <= 0) {
      throw new Error(`GameLoop: dt must be a positive finite number, got ${String(dt)}`);
    }
    const maxFrameTime = options.maxFrameTime ?? 0.25;
    if (!Number.isFinite(maxFrameTime) || maxFrameTime <= 0) {
      throw new Error(`GameLoop: maxFrameTime must be positive, got ${String(maxFrameTime)}`);
    }
    this.dt = dt;
    this.maxFrameTime = maxFrameTime;
    this.requestFrame =
      options.requestFrame ??
      ((cb) =>
        requestAnimationFrame((nowMs) => {
          cb(nowMs);
        }));
    this.cancelFrame = options.cancelFrame ?? ((handle) => { cancelAnimationFrame(handle); });
    this.now = options.now ?? (() => performance.now());
    this.stepFn = stepFn;
    this.renderFn = renderFn;
  }

  /** Fixed steps executed since construction. */
  get stepCount(): number {
    return this.steps;
  }

  /** True while the loop is scheduling frames. */
  get isRunning(): boolean {
    return this.running;
  }

  /** Start the loop. Idempotent. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimeMs = this.now();
    this.simulated = 0;
    this.scheduleFrame();
  }

  /** Stop the loop and cancel any pending frame. Idempotent. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.frameHandle !== null) {
      this.cancelFrame(this.frameHandle);
      this.frameHandle = null;
    }
  }

  private scheduleFrame(): void {
    this.frameHandle = this.requestFrame((nowMs) => {
      if (!this.running) return;
      const frameTimeSec = Math.max(0, (nowMs - this.lastTimeMs) / 1000);
      this.lastTimeMs = nowMs;
      this.advance(frameTimeSec);
      // Reschedule only while still running: `stop()` inside a step (or
      // render) must not be followed by another frame. Read the flag
      // through a getter so control-flow narrowing cannot prove it
      // "always truthy" — the guard is real (a step may call stop()).
      if (this.isRunning) this.scheduleFrame();
    });
  }

  /**
   * Advance the loop by `frameTimeSec` seconds of real time: run as many
   * fixed steps as the accumulator allows (capped by maxFrameTime), then
   * render with the leftover fraction as interpolation alpha.
   *
   * Returns the number of fixed steps executed.
   */
  advance(frameTimeSec: number): number {
    if (!Number.isFinite(frameTimeSec) || frameTimeSec < 0) {
      throw new Error(`GameLoop: frameTime must be a non-negative finite number`);
    }
    // Spiral-of-death guard: never simulate more than maxFrameTime per frame.
    const clamped = Math.min(frameTimeSec, this.maxFrameTime);
    this.simulated += clamped;
    // Derive the step count from the total simulated time instead of
    // repeatedly subtracting dt: repeated subtraction accumulates
    // floating-point drift (60 subtractions of 1/60 from 1.0 leave a
    // ~1e-16 residue, silently dropping a step). A tiny epsilon absorbs
    // the same residue when the total lands just below a step boundary.
    const EPS = 1e-9;
    const targetSteps = Math.floor((this.simulated + EPS) / this.dt);
    let steps = 0;
    while (this.steps < targetSteps) {
      this.stepFn(this.dt);
      this.steps++;
      steps++;
    }
    // Leftover fraction of a step, in [0, 1): the interpolation alpha.
    // Computed from the step count (not total simulated time) so the
    // floating-point residue of the total cannot leak into alpha; a tiny
    // negative residue (total lands just below a boundary) clamps to 0.
    const alpha = (this.simulated - this.steps * this.dt) / this.dt;
    this.renderFn(alpha < 0 ? 0 : alpha >= 1 ? 0 : alpha);
    return steps;
  }
}