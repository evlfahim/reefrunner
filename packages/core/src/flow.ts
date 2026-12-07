/**
 * The live current field: curl noise + a drifting eddy layer.
 *
 * Design goals (from the plan):
 *  - `sampleFlow(x, y, t)` is a PURE function of its inputs: same seed,
 *    same coordinates, same time -> bitwise-identical velocity, in any
 *    sampling order, in Node or in the browser.
 *  - The field is (numerically) divergence-free: water neither piles up
 *    nor drains away, it just shoves you around. The curl-noise layer is
 *    the curl of a scalar potential, and the eddy layer is a pure
 *    rotational vortex, so both are divergence-free by construction.
 *
 * No DOM, no RNG state consumed at sample time — the field is fully
 * reproducible from (seed, config, x, y, t) alone.
 */

import { vec2, vecLen, vecIsFinite, hashStringToSeed } from './math.js';
import type { Vec2 } from './math.js';

/** Tunable knobs for a flow field. All optional; sensible reef defaults. */
export interface FlowConfig {
  /**
   * Multiplier applied to the curl-noise layer, interpreted as a target
   * peak speed in world units/s: the raw curl (which is O(1) in potential
   * units) is normalized by `noiseScale` so `flowStrength` means "how fast
   * the water actually moves", independent of the noise frequency.
   * Default 1.
   */
  flowStrength?: number;
  /** Spatial frequency of the base noise octave (per world unit). Default 0.004. */
  noiseScale?: number;
  /** Velocity at which the noise potential itself drifts (world units/s). */
  potentialDrift?: Vec2;
  /** Number of drifting eddies. Default 6. */
  eddyCount?: number;
  /** Eddy radius (world units). Default 140. */
  eddyRadius?: number;
  /** Peak tangential speed scale per eddy (world units/s). Default 45. */
  eddyStrength?: number;
  /** Speed at which eddy centres drift (world units/s). Default 12. */
  eddyDriftSpeed?: number;
}

/** Resolved configuration (defaults filled in). */
export interface ResolvedFlowConfig {
  flowStrength: number;
  noiseScale: number;
  potentialDrift: Vec2;
  eddyCount: number;
  eddyRadius: number;
  eddyStrength: number;
  eddyDriftSpeed: number;
}

/** One drifting rotational vortex. */
interface Eddy {
  /** Starting centre. */
  x0: number;
  y0: number;
  /** Constant drift velocity. */
  vx: number;
  vy: number;
  /** Signed strength: positive = CCW, negative = CW. */
  strength: number;
}

/**
 * Rescales the raw central-difference curl of the quintic value noise to
 * O(1) before the noiseScale normalization, so `flowStrength` is a direct
 * speed multiplier in world units/s (see sampleCurlNoise).
 */
const CURL_GAIN = 12;

/**
 * A seeded, deterministic, divergence-free current field.
 * Build one with `createFlowField(seed, config)` and sample it with
 * `field.sampleFlow(x, y, t)`.
 */
export class FlowField {
  readonly seed: number;
  readonly config: ResolvedFlowConfig;
  private readonly eddies: Eddy[];

  constructor(seed: number | string, config: FlowConfig = {}) {
    this.seed = typeof seed === 'string' ? hashStringToSeed(seed) : seed >>> 0;
    this.config = {
      flowStrength: config.flowStrength ?? 1,
      noiseScale: config.noiseScale ?? 0.004,
      potentialDrift: config.potentialDrift ?? vec2(9, -6),
      eddyCount: config.eddyCount ?? 6,
      eddyRadius: config.eddyRadius ?? 140,
      eddyStrength: config.eddyStrength ?? 45,
      eddyDriftSpeed: config.eddyDriftSpeed ?? 12,
    };
    this.eddies = this.buildEddies();
  }

  /**
   * Sample the current velocity at (x, y) at time t (seconds).
   * Pure: no internal state is touched, so call order never matters.
   */
  sampleFlow(x: number, y: number, t: number): Vec2 {
    const curl = this.sampleCurlNoise(x, y, t);
    const eddies = this.sampleEddies(x, y, t);
    // flowStrength scales BOTH layers: it is the field's overall speed
    // multiplier, so the sweep CLI's flowStrength axis and the level's
    // difficulty ramp move the whole current, not just the noise layer.
    const out = vec2(
      (curl.x + eddies.x) * this.config.flowStrength,
      (curl.y + eddies.y) * this.config.flowStrength,
    );
    if (!vecIsFinite(out)) {
      throw new Error('sampleFlow produced a non-finite vector');
    }
    return out;
  }

  /**
   * The scalar potential whose curl is the noise layer. Exposed because
   * later systems (silt scour, telegraphs) may want to read it directly.
   */
  potential(x: number, y: number, t: number): number {
    const { noiseScale, potentialDrift } = this.config;
    const s = noiseScale;
    // Two octaves; each octave drifts through the lattice over time so the
    // field evolves without ever consuming RNG state.
    const o1 = valueNoise2(
      x * s + potentialDrift.x * t * s,
      y * s + potentialDrift.y * t * s,
      this.seed,
    );
    const o2 = valueNoise2(
      x * 2 * s - potentialDrift.y * 0.7 * t * s,
      y * 2 * s + potentialDrift.x * 0.5 * t * s,
      (this.seed ^ 0x9e3779b9) >>> 0,
    );
    return o1 + 0.5 * o2;
  }

  // -- internals ------------------------------------------------------------

  /**
   * Curl of the potential via central differences: v = (dPsi/dy, -dPsi/dx).
   * Central differences in x and y commute exactly, so the discrete
   * divergence of this layer is zero up to floating-point rounding.
   *
   * The raw curl is divided by `noiseScale`: the potential is O(1) in
   * lattice units, so dPsi/dx scales with the noise frequency. Normalizing
   * by it makes the layer's speed independent of `noiseScale`, so
   * `flowStrength` is a direct speed multiplier (world units/s) — the
   * field stays alive at the level's default `flowStrength` (~0.85)
   * instead of collapsing to ~0.003 u/s.
   *
   * The raw central-difference curl of quintic value noise is O(0.01) in
   * lattice units (the quintic fade flattens the lattice edges), so a bare
   * 1/noiseScale gain would still leave the corridor nearly dead. The
   * CURL_GAIN constant rescales the raw curl to O(1) before the
   * noiseScale normalization, so `flowStrength` is a true speed in
   * world units/s: at the level's default 0.9-1.5 (step-27 sweep-tuned)
   * the median corridor current is ~4-11 u/s and peaks stay far under
   * the sim's 250 u/s bound.
   */
  private sampleCurlNoise(x: number, y: number, t: number): Vec2 {
    const h = 1e-3;
    const invScale = CURL_GAIN / this.config.noiseScale;
    const dPsiDy = (this.potential(x, y + h, t) - this.potential(x, y - h, t)) / (2 * h);
    const dPsiDx = (this.potential(x + h, y, t) - this.potential(x - h, y, t)) / (2 * h);
    return vec2(dPsiDy * invScale, -dPsiDx * invScale);
  }

  /**
   * Sum of drifting vortices. Each eddy contributes
   *   v = strength * g(r^2) * (-dy, dx) / R,  g(u) = exp(-u)
   * which is exactly divergence-free for ANY radial profile g:
   *   d/dx[g*(-y)] + d/dy[g*(x)] = g'·2x·(-y) + g'·2y·x = 0 identically.
   */
  private sampleEddies(x: number, y: number, t: number): Vec2 {
    let vx = 0;
    let vy = 0;
    const { eddyRadius, eddyStrength } = this.config;
    const invR2 = 1 / (eddyRadius * eddyRadius);
    for (const e of this.eddies) {
      const cx = e.x0 + e.vx * t;
      const cy = e.y0 + e.vy * t;
      const dx = x - cx;
      const dy = y - cy;
      const r2 = (dx * dx + dy * dy) * invR2;
      if (r2 > 9) continue; // exp(-9) ~ 1e-4: beyond 3 radii, ignore.
      const falloff = Math.exp(-r2);
      const k = (e.strength * eddyStrength * falloff) / eddyRadius;
      vx += -dy * k;
      vy += dx * k;
    }
    return vec2(vx, vy);
  }

  /**
   * Deterministically place the eddies from the seed.
   *
   * Eddies live inside the playable band (y in [-250, 250]) so the current
   * actually reaches the runner's corridor, and drift horizontally only
   * (vy = 0): a purely horizontal drift keeps every eddy centre inside the
   * band forever, so the water stays alive along the whole path instead of
   * wandering off to y ~ -800 within seconds.
   */
  private buildEddies(): Eddy[] {
    const eddies: Eddy[] = [];
    const { eddyCount, eddyDriftSpeed } = this.config;
    for (let i = 0; i < eddyCount; i++) {
      // Per-eddy sub-seed so adding/removing eddies doesn't reshuffle the rest.
      const sub = (this.seed ^ Math.imul(i + 1, 0x85ebca6b)) >>> 0;
      const speed = eddyDriftSpeed * (0.5 + ((sub >>> 8) % 100) / 100);
      eddies.push({
        x0: ((sub >>> 16) % 2000) - 1000,
        // Playable band: y in [-250, 250], deterministic from the seed.
        y0: (((sub >>> 24) % 500) - 250) * 0.5,
        vx: speed,
        vy: 0,
        strength: i % 2 === 0 ? 1 : -1,
      });
    }
    return eddies;
  }
}

/** Build a flow field from a seed string or number. */
export function createFlowField(seed: number | string, config?: FlowConfig): FlowField {
  return new FlowField(seed, config);
}

/** Convenience wrapper matching the plan's `sampleFlow(x, y, t)` shape. */
export function sampleFlow(field: FlowField, x: number, y: number, t: number): Vec2 {
  return field.sampleFlow(x, y, t);
}

// ---------------------------------------------------------------------------
// Seeded value noise (pure lattice hashing — no tables, no state).
// ---------------------------------------------------------------------------

/** Deterministic 32-bit lattice hash -> float in [0, 1). */
function latticeHash(ix: number, iy: number, seed: number): number {
  let h = (seed ^ Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  h = Math.imul(h, 0x294a3c5f) >>> 0;
  h ^= h >>> 4;
  return h / 4294967296;
}

/** Quintic fade: C2-continuous, so second derivatives stay bounded. */
function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** 2D value noise in [0, 1) with smooth bilinear interpolation. */
function valueNoise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fade(fx);
  const v = fade(fy);
  const v00 = latticeHash(ix, iy, seed);
  const v10 = latticeHash(ix + 1, iy, seed);
  const v01 = latticeHash(ix, iy + 1, seed);
  const v11 = latticeHash(ix + 1, iy + 1, seed);
  const a = v00 + (v10 - v00) * u;
  const b = v01 + (v11 - v01) * u;
  return a + (b - a) * v;
}

/**
 * Numerical divergence of a vector field at (x, y) at time t, via central
 * differences with step h. Used by tests (and later by the sim harness) to
 * verify the field stays divergence-free.
 */
export function numericalDivergence(
  field: FlowField,
  x: number,
  y: number,
  t: number,
  h = 1e-3,
): number {
  const dvx = (field.sampleFlow(x + h, y, t).x - field.sampleFlow(x - h, y, t).x) / (2 * h);
  const dvy = (field.sampleFlow(x, y + h, t).y - field.sampleFlow(x, y - h, t).y) / (2 * h);
  return dvx + dvy;
}

/** Magnitude of the flow at a point — handy for boundedness assertions. */
export function flowSpeed(field: FlowField, x: number, y: number, t: number): number {
  return vecLen(field.sampleFlow(x, y, t));
}