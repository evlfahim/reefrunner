/**
 * The headless simulation harness: run a seeded reef for N seconds with no
 * DOM, no renderer and no input device, and report the metrics that matter
 * (doors found, reroutes, deaths, Surge uptime) plus invariant violations.
 *
 * The harness assembles the full world from a `LevelJSON` (step 9):
 *  - a FlowField from the level's flow config,
 *  - a SiltField over every door in the level,
 *  - a CorridorGraph rebuilt from the level's exported nodes/doors,
 *  - a Runner advecting through the level's coral field,
 * driven by a small deterministic "pilot" policy so runs are interesting
 * without a human. Everything is a pure function of (seed, seconds, policy),
 * so the same inputs always produce the same metrics.
 *
 * Invariants checked every step (any violation is recorded, never thrown):
 *  - NO NaN: runner state, silt densities and flow speeds stay finite;
 *  - NO STUCK-IN-WALL: a living runner is never left overlapping coral;
 *  - BOUNDED FLOW: the local current speed never exceeds `MAX_FLOW_SPEED`.
 */

import { vecLen } from './math.js';
import { FlowField } from './flow.js';
import { SiltField } from './silt.js';
import { createCorridorGraph } from './corridor.js';
import { Runner } from './runner.js';
import type { CoralObstacle, RunnerInput } from './runner.js';
import { generateLevelJSON, sampleDifficulty } from './level.js';
import type { LevelJSON } from './level.js';
import { FIXED_DT } from './index.js';

/**
 * Upper bound on the local current speed the invariant checks enforce.
 * The field's own construction (curl noise + falloff-limited eddies) keeps
 * speeds far below this; exceeding it means the field misbehaved.
 */
export const MAX_FLOW_SPEED = 250;

/** Surge level at or above which the runner counts as "up" (can shatter coral). */
export const SURGE_UPTIME_THRESHOLD_FALLBACK = 0.34;

/** Options for a simulation run. */
export interface SimOptions {
  /** Seconds to simulate. Default 60. */
  seconds?: number;
  /** Level generator config forwarded to `generateLevelJSON`. */
  level?: Parameters<typeof generateLevelJSON>[1];
  /**
   * Pre-built level to simulate instead of generating one (used by the
   * balance sweep to inject a door-spacing-pruned level). Mutually
   * exclusive with `level`: when both are given, `levelJSON` wins.
   */
  levelJSON?: LevelJSON;
  /** Per-step input policy; defaults to the built-in deterministic pilot. */
  policy?: SimPolicy;
  /** Fixed timestep override (defaults to the core FIXED_DT). */
  dt?: number;
}

/** A per-step input policy: given world context, return this step's input. */
export type SimPolicy = (ctx: SimPolicyContext) => RunnerInput;

/** What the policy gets to see each step. */
export interface SimPolicyContext {
  /** Simulated time at the END of this step (seconds). */
  t: number;
  /** Zero-based step index. */
  step: number;
  /** The live runner (read pos/vel/surge/alive; snapshot() for cooldowns). */
  runner: Runner;
  /** The coral field. */
  obstacles: readonly CoralObstacle[];
}

/** One invariant violation found during a run. */
export interface SimViolation {
  /** Zero-based step index where it was found. */
  step: number;
  /** Simulated time (seconds). */
  t: number;
  /** Which invariant broke. */
  kind: 'nan' | 'stuck-in-wall' | 'unbounded-flow';
  /** Human-readable detail. */
  detail: string;
}

/** The metrics a run reports. */
export interface SimMetrics {
  /** Seed the level was generated from (string form). */
  seed: string;
  /** Simulated seconds. */
  seconds: number;
  /** Fixed steps simulated. */
  steps: number;
  /** Non-permanent doors that opened at least once during the run. */
  doorsFound: number;
  /** Close events on non-permanent doors (re-burial or reroute latch). */
  reroutes: number;
  /** 1 if the runner died, else 0. */
  deaths: number;
  /** Fraction of steps the runner was alive with Surge >= coral cost. */
  surgeUptime: number;
  /** Furthest x reached (world units). */
  distance: number;
  /** Coral hits survived (each spent Surge). */
  hits: number;
  /** Fastest local flow speed observed at the runner (world units/s). */
  maxFlowSpeed: number;
  /** Final runner snapshot. */
  finalSnapshot: Runner['snapshot'] extends () => infer S ? S : never;
  /** Invariant violations found (empty when the run is clean). */
  violations: SimViolation[];
}

/**
 * Run a headless simulation of a seeded reef.
 *
 * Deterministic: same (seed, options) -> same metrics, byte-for-byte.
 */
export function runSim(seed: string | number, options: SimOptions = {}): SimMetrics {
  const seconds = options.seconds ?? 60;
  const dt = options.dt ?? FIXED_DT;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`runSim: seconds must be a positive finite number, got ${String(seconds)}`);
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new Error(`runSim: dt must be a positive finite number, got ${String(dt)}`);
  }
  const policy = options.policy ?? longRunPolicy;

  const level = options.levelJSON ?? generateLevelJSON(seed, options.level);
  const world = buildSimWorld(level);
  const steps = Math.round(seconds / dt);

  let reroutes = 0;
  let surgeUptimeSteps = 0;
  let maxFlowSpeed = 0;
  const violations: SimViolation[] = [];
  const openedDoors = new Set<string>();
  const surgeUptimeThreshold = world.runner.config.coralSurgeCost;

  for (let i = 0; i < steps; i++) {
    const t = (i + 1) * dt;

    // 1. Pilot decides this step's input.
    const input = policy({ t, step: i, runner: world.runner, obstacles: world.obstacles });

    // 2. Bounded-flow invariant + runner physics.
    const flow = world.flow.sampleFlow(world.runner.pos.x, world.runner.pos.y, t);
    const flowSpeed = vecLen(flow);
    if (!Number.isFinite(flowSpeed)) {
      violations.push({ step: i, t, kind: 'nan', detail: 'flow speed is not finite' });
    } else if (flowSpeed > MAX_FLOW_SPEED) {
      violations.push({
        step: i,
        t,
        kind: 'unbounded-flow',
        detail: `flow speed ${flowSpeed.toFixed(2)} exceeds ${String(MAX_FLOW_SPEED)}`,
      });
    }
    if (flowSpeed > maxFlowSpeed) maxFlowSpeed = flowSpeed;
    world.runner.step(dt, t, world.flow, input, world.obstacles);

    // 3. No-NaN invariant on the runner (the runner throws on its own, but
    //    check defensively so a future refactor cannot mask it).
    const snap = world.runner.snapshot();
    if (
      !Number.isFinite(snap.pos.x) ||
      !Number.isFinite(snap.pos.y) ||
      !Number.isFinite(snap.vel.x) ||
      !Number.isFinite(snap.vel.y) ||
      !Number.isFinite(snap.surge)
    ) {
      violations.push({ step: i, t, kind: 'nan', detail: 'runner state is not finite' });
    }

    // 4. No-stuck-in-wall invariant: a living runner is never left inside coral.
    if (world.runner.alive) {
      for (const o of world.obstacles) {
        if (world.runner.collidesWith(o)) {
          violations.push({
            step: i,
            t,
            kind: 'stuck-in-wall',
            detail: `runner overlaps coral ${o.id} after step`,
          });
          break;
        }
      }
    }

    // 5. Silt + corridor advance; count doors found and reroutes.
    world.silt.step(dt, t);
    const events = world.corridor.step(dt, t, world.silt);
    for (const e of events) {
      const door = world.doorById.get(e.doorId);
      if (!door || door.alwaysOpen) continue;
      if (e.state === 'open') openedDoors.add(e.doorId);
      else reroutes++;
    }

    // 6. Silt densities stay finite and in range.
    const siltSnap = world.silt.snapshot();
    for (let d = 0; d < siltSnap.densities.length; d++) {
      const density = siltSnap.densities[d];
      if (density === undefined || !Number.isFinite(density) || density < 0 || density > 1) {
        violations.push({
          step: i,
          t,
          kind: 'nan',
          detail: `silt density ${String(density)} out of range for door ${siltSnap.ids[d] ?? '?'}`,
        });
        break;
      }
    }

    // 7. Surge uptime: alive with enough Surge to shatter coral.
    if (world.runner.alive && snap.surge >= surgeUptimeThreshold) {
      surgeUptimeSteps++;
    }
  }

  const finalSnapshot = world.runner.snapshot();
  return {
    seed: String(seed),
    seconds,
    steps,
    doorsFound: openedDoors.size,
    reroutes,
    deaths: world.runner.alive ? 0 : 1,
    surgeUptime: steps > 0 ? surgeUptimeSteps / steps : 0,
    distance: finalSnapshot.distance,
    hits: finalSnapshot.hits,
    maxFlowSpeed,
    finalSnapshot,
    violations,
  };
}

/** The assembled world a sim run drives. */
export interface SimWorld {
  level: LevelJSON;
  flow: FlowField;
  silt: SiltField;
  corridor: ReturnType<typeof createCorridorGraph>;
  runner: Runner;
  obstacles: readonly CoralObstacle[];
  doorById: Map<string, { alwaysOpen: boolean }>;
}

/**
 * Build the full simulation world from a level: flow field, silt field,
 * corridor graph (rebuilt from the exported nodes/doors) and runner.
 */
export function buildSimWorld(level: LevelJSON): SimWorld {
  const flow = new FlowField(level.seedNumber, level.flow);
  const silt = new SiltField(flow, level.doors, level.silt, level.seedNumber);
  const corridor = createCorridorGraph(level.nodes, level.doors, {}, level.seedNumber);
  const runner = new Runner({}, level.seedNumber);
  const doorById = new Map<string, { alwaysOpen: boolean }>(
    level.doors.map((d) => [d.id, { alwaysOpen: d.alwaysOpen }]),
  );
  return { level, flow, silt, corridor, runner, obstacles: level.coral, doorById };
}

/**
 * The pilot policy: dash whenever the cooldown allows, and steer vertically
 * away from coral that is close ahead (choosing whichever side has more
 * room). Pure function of the world state, so runs replay.
 */
export function pilotPolicy(ctx: SimPolicyContext): RunnerInput {
  const { runner, obstacles } = ctx;
  const input: RunnerInput = {};
  if (!runner.alive) return input;

  const snap = runner.snapshot();
  if (snap.dashCooldown <= 0) input.dash = true;

  // Look ahead for coral within a short window and steer around it.
  const lookahead = 110;
  const band = 70;
  for (const o of obstacles) {
    const ahead = o.x > runner.pos.x - runner.config.radius && o.x < runner.pos.x + lookahead;
    const inBand = runner.pos.y > o.y - band && runner.pos.y < o.y + o.h + band;
    if (!ahead || !inBand) continue;
    const roomUp = runner.pos.y - o.y;
    const roomDown = o.y + o.h - runner.pos.y;
    if (roomUp >= roomDown) input.up = true;
    else input.down = true;
    if (snap.jumpCooldown <= 0 && roomUp < 40) input.jump = true;
    break;
  }
  return input;
}

/**
 * The survival pilot policy: same steering as `pilotPolicy`, but it also
 * spends Surge to shatter coral instead of dying on it, so long runs (the
 * 60-second harness default) actually reach the hidden doors and exercise
 * the rerouting rules. Deterministic: pure function of the world state.
 */
export function survivalPolicy(ctx: SimPolicyContext): RunnerInput {
  const { runner, obstacles } = ctx;
  const input = pilotPolicy(ctx);
  if (!runner.alive) return input;

  // If coral is close ahead and we cannot steer clear in time, shatter it.
  const lookahead = 60;
  const band = 40;
  for (const o of obstacles) {
    const ahead = o.x > runner.pos.x - runner.config.radius && o.x < runner.pos.x + lookahead;
    const inBand = runner.pos.y > o.y - band && runner.pos.y < o.y + o.h + band;
    if (ahead && inBand && runner.surge >= runner.config.coralSurgeCost) {
      // Nudge toward the roomier side while committing to the shatter.
      const roomUp = runner.pos.y - o.y;
      const roomDown = o.y + o.h - runner.pos.y;
      if (roomUp >= roomDown) input.up = true;
      else input.down = true;
      break;
    }
  }
  return input;
}

/**
 * The long-run pilot policy: `survivalPolicy` plus a Surge budget rule —
 * when Surge is running low and coral is still ahead, stop burning Surge on
 * evasion and ride the current (the alignment that regenerates Surge) until
 * the meter recovers. This keeps the runner alive long enough for the
 * 60-second harness to reach the hidden doors and exercise the rerouting
 * rules. Deterministic: pure function of the world state.
 */
export function longRunPolicy(ctx: SimPolicyContext): RunnerInput {
  const { runner } = ctx;
  const input = survivalPolicy(ctx);
  if (!runner.alive) return input;

  // Surge budget: below the shatter cost, stop burning Surge on evasion and
  // ride the current until the meter recovers.
  if (runner.surge < runner.config.coralSurgeCost) {
    delete input.up;
    delete input.down;
    delete input.jump;
    // Ride the current: follow its vertical component.
    const flow = runnerVelFollowsCurrent(runner);
    if (flow < 0) input.up = true;
    else if (flow > 0) input.down = true;
  }
  return input;
}

/**
 * Sign helper: the vertical component of the local flow at the runner,
 * sampled through the runner's own position (positive = flow pushes down).
 */
function runnerVelFollowsCurrent(runner: Runner): number {
  // The runner does not hold a flow reference; the policy context does not
  // either, so approximate the current's vertical sign from the velocity
  // the runner is already being advected toward (velocity tracks the flow).
  return runner.vel.y;
}

/**
 * Format sim metrics as the CLI report lines. Pure, so tests can assert on
 * the exact output shape.
 */
export function formatSimReport(m: SimMetrics): string {
  const lines = [
    `seed: ${m.seed}`,
    `seconds: ${String(m.seconds)} (${String(m.steps)} steps)`,
    `doors found: ${String(m.doorsFound)}`,
    `reroutes: ${String(m.reroutes)}`,
    `deaths: ${String(m.deaths)}`,
    `surge uptime: ${(m.surgeUptime * 100).toFixed(1)}%`,
    `distance: ${m.distance.toFixed(1)}  hits: ${String(m.hits)}`,
    `max flow speed: ${m.maxFlowSpeed.toFixed(1)} (bound ${String(MAX_FLOW_SPEED)})`,
    `invariants: ${m.violations.length === 0 ? 'OK' : `${String(m.violations.length)} VIOLATIONS`}`,
  ];
  for (const v of m.violations) {
    lines.push(`  [${v.kind}] step ${String(v.step)} t=${v.t.toFixed(2)}: ${v.detail}`);
  }
  return lines.join('\n');
}

/** Re-exported so consumers of sim.ts need only one import. */
export { sampleDifficulty };