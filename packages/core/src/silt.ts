/**
 * The silt/visibility field: hidden coral doors are buried under silt until
 * the local current scours it away.
 *
 * Model (deterministic, DOM-free, replay-safe):
 *  - Each door carries a local silt density in [0, maxDensity], starting at
 *    `initialDensity` (default: fully buried).
 *  - Every `step(dt, t)`, the flow field is sampled at the door's position:
 *      * ADVECTION/SCOUR: fast water carries silt away — density drops at
 *        `scourRate * |v|` per second.
 *      * SETTLING: slow water lets suspended silt settle back — density
 *        regrows toward `maxDensity` at `settleRate` per second.
 *    Integrated with semi-implicit Euler at the fixed timestep, so the
 *    result depends only on (seed, config, door positions, dt sequence).
 *  - A door is REVEALED once its local density falls below `revealThreshold`
 *    (pure function `isDoorRevealed(door, silt)`), and can re-bury itself if
 *    the current dies down and silt settles back over it.
 *
 * No RNG state is consumed at step time — everything is a pure function of
 * the flow field and the integration history, so replays are byte-stable.
 */

import { vecLen, hashStringToSeed } from './math.js';
import type { Vec2 } from './math.js';
import type { FlowField } from './flow.js';

/** Tunable knobs for the silt field. All optional; sensible reef defaults. */
export interface SiltConfig {
  /** Starting density of every door (0..maxDensity). Default 1 (buried). */
  initialDensity?: number;
  /** Silt scoured per unit of flow speed per second. Default 0.02. */
  scourRate?: number;
  /** Silt settling back per second (toward maxDensity). Default 0.01. */
  settleRate?: number;
  /** Density below which a door counts as revealed. Default 0.35. */
  revealThreshold?: number;
  /** Upper clamp for density. Default 1. */
  maxDensity?: number;
}

/** Resolved configuration (defaults filled in). */
export interface ResolvedSiltConfig {
  initialDensity: number;
  scourRate: number;
  settleRate: number;
  revealThreshold: number;
  maxDensity: number;
}

/** A hidden coral door the silt field watches. */
export interface SiltDoor {
  /** Stable identifier (used as the density key; also used by the graph). */
  id: string;
  /** Door position in world units. */
  x: number;
  y: number;
}

/** Serialisable state of a silt field (for snapshots / replay verification). */
export interface SiltSnapshot {
  /** Door ids in insertion order. */
  ids: string[];
  /** Local density per door, same order as `ids`. */
  densities: number[];
  /** Simulated time in seconds. */
  t: number;
}

/**
 * The silt density field around a set of doors.
 * Build with `createSiltField(flow, doors, config)` and advance with
 * `step(dt, t)`; query with `densityAt` / `isDoorRevealed`.
 */
export class SiltField {
  readonly seed: number;
  readonly config: ResolvedSiltConfig;
  private readonly flow: FlowField;
  private readonly doors: SiltDoor[];
  private readonly densities: Map<string, number>;
  private time: number;

  constructor(flow: FlowField, doors: SiltDoor[], config: SiltConfig = {}, seed?: number | string) {
    this.flow = flow;
    this.doors = doors.map((d) => ({ ...d }));
    this.seed =
      seed !== undefined
        ? typeof seed === 'string'
          ? hashStringToSeed(seed)
          : seed >>> 0
        : flow.seed;
    this.config = {
      initialDensity: clamp01(config.initialDensity ?? 1),
      scourRate: config.scourRate ?? 0.02,
      settleRate: config.settleRate ?? 0.01,
      revealThreshold: clamp01(config.revealThreshold ?? 0.35),
      maxDensity: clamp01(config.maxDensity ?? 1),
    };
    if (this.config.initialDensity > this.config.maxDensity) {
      throw new Error('initialDensity cannot exceed maxDensity');
    }
    this.densities = new Map();
    for (const d of this.doors) {
      this.densities.set(d.id, this.config.initialDensity);
    }
    this.time = 0;
  }

  /** Current simulated time in seconds. */
  get t(): number {
    return this.time;
  }

  /**
   * Advance the field by dt seconds, sampled at time t.
   * Semi-implicit Euler: scour uses the flow at the START of the interval
   * (the flow field is pure, so this is exactly reproducible), settling
   * pulls density toward maxDensity exponentially.
   */
  step(dt: number, t: number = this.time): void {
    if (!Number.isFinite(dt) || dt < 0) {
      throw new Error(`step: dt must be a non-negative finite number, got ${String(dt)}`);
    }
    const { scourRate, settleRate, maxDensity } = this.config;
    for (const door of this.doors) {
      const v: Vec2 = this.flow.sampleFlow(door.x, door.y, t);
      const speed = vecLen(v);
      let density = this.densities.get(door.id) ?? maxDensity;
      // Scour: fast water strips silt away.
      density -= scourRate * speed * dt;
      // Settle: suspended silt falls back out, exponentially toward max.
      density += settleRate * (maxDensity - density) * dt;
      this.densities.set(door.id, clamp(density, 0, maxDensity));
    }
    this.time = t;
  }

  /** Local silt density at a door (maxDensity if the door is unknown). */
  densityAt(door: Pick<SiltDoor, 'id'>): number {
    return this.densities.get(door.id) ?? this.config.maxDensity;
  }

  /** True when this door's local silt is below the reveal threshold. */
  isDoorRevealed(door: Pick<SiltDoor, 'id'>): boolean {
    return isDoorRevealed(door, this.densityAt(door), this.config.revealThreshold);
  }

  /** Flow speed the field is currently seeing at a door (diagnostics). */
  flowSpeedAt(door: Pick<SiltDoor, 'x' | 'y'>, t: number = this.time): number {
    return vecLen(this.flow.sampleFlow(door.x, door.y, t));
  }

  /** Serialisable snapshot (density per door, in insertion order). */
  snapshot(): SiltSnapshot {
    return {
      ids: this.doors.map((d) => d.id),
      densities: this.doors.map((d) => this.densities.get(d.id) ?? this.config.maxDensity),
      t: this.time,
    };
  }

  /** Restore a snapshot taken from an identically-configured field. */
  restore(snap: SiltSnapshot): void {
    if (snap.ids.length !== this.doors.length) {
      throw new Error('restore: snapshot door count does not match field');
    }
    for (let i = 0; i < snap.ids.length; i++) {
      const id = snap.ids[i];
      const density = snap.densities[i];
      if (id === undefined || density === undefined || id !== this.doors[i]?.id) {
        throw new Error('restore: snapshot door order does not match field');
      }
      if (!Number.isFinite(density) || density < 0 || density > this.config.maxDensity) {
        throw new Error(`restore: invalid density ${String(density)} for door ${id}`);
      }
      this.densities.set(id, density);
    }
    this.time = snap.t;
  }
}

/** Build a silt field from a flow field and a set of doors. */
export function createSiltField(
  flow: FlowField,
  doors: SiltDoor[],
  config?: SiltConfig,
  seed?: number | string,
): SiltField {
  return new SiltField(flow, doors, config, seed);
}

/** Clamp v into [lo, hi]. */
function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Clamp v into [0, 1]. */
function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/**
 * Pure reveal rule: a door is revealed when its local silt density has been
 * scoured below the threshold. Exposed standalone (per the plan's
 * `isDoorRevealed(door, silt)` shape) so the corridor graph can test doors
 * against any density source.
 */
export function isDoorRevealed(
  door: Pick<SiltDoor, 'id'>,
  silt: number,
  threshold = 0.35,
): boolean {
  if (!Number.isFinite(silt)) {
    throw new Error(`isDoorRevealed: non-finite silt density for door ${door.id}`);
  }
  return silt < threshold;
}