/**
 * Zero-asset particle layers for the ReefRunner presentation.
 *
 * Everything here is drawn from live state — no sprites, no textures, no
 * binary assets. Two layers live in this module:
 *
 *  1. `ParticleLayer`: ambient drifting motes (plankton/marine snow) advected
 *     by the live flow field, with a seeded spawn so the drift is
 *     deterministic per seed. Motes wrap around the camera view, so the
 *     layer is infinite with a fixed particle budget.
 *
 *  2. `ShimmerBursts`: short-lived shimmer bursts fired when a hidden door
 *     is scoured open — a ring of expanding, fading glints drawn from pure
 *     math (no assets).
 *
 * Both layers are pure presentation: they read the world, never mutate it,
 * and are fully deterministic given the same seed and update times.
 */

import type { Vec2 } from '@reefrunner/core';
import { hashStringToSeed, mulberry32 } from '@reefrunner/core';

/** The minimum flow surface the particle layer needs (structural subset). */
export interface FlowSampler {
  sampleFlow(x: number, y: number, t: number): Vec2;
}

/** One ambient mote. */
interface Mote {
  x: number;
  y: number;
  /** Base drift speed multiplier (per-mote, seeded). */
  drift: number;
  /** Base radius in world units (per-mote, seeded). */
  radius: number;
  /** Twinkle phase offset (per-mote, seeded). */
  phase: number;
}

/** One shimmer burst (door-reveal glint). */
export interface ShimmerBurst {
  /** World position of the burst centre. */
  x: number;
  y: number;
  /** Simulated time the burst was fired. */
  t0: number;
  /** Burst lifetime in seconds. */
  life: number;
  /** Number of glints around the ring (seeded per burst). */
  glints: number;
  /** Per-glint angle jitter (seeded per burst). */
  jitter: number[];
}

/** Options for the ambient particle layer. */
export interface ParticleLayerOptions {
  /** Number of ambient motes. Default 90. */
  count?: number;
  /** Seed string for the deterministic spawn. Default 'reef-motes'. */
  seed?: string;
}

/** Resolved particle-layer options. */
export interface ResolvedParticleOptions {
  count: number;
  seed: string;
}

/**
 * The ambient drifting particle layer: plankton/marine-snow motes advected
 * by the live current field. Deterministic per seed; wraps around the
 * camera view so a fixed budget covers an infinite run.
 */
export class ParticleLayer {
  readonly options: ResolvedParticleOptions;
  private readonly motes: Mote[];

  constructor(options: ParticleLayerOptions = {}) {
    const count = options.count ?? 90;
    const seed = options.seed ?? 'reef-motes';
    if (!Number.isInteger(count) || count < 0 || count > 10_000) {
      throw new Error(`ParticleLayer: count must be an integer in [0, 10000], got ${String(count)}`);
    }
    const rng = mulberry32(hashStringToSeed(seed));
    this.options = { count, seed };
    this.motes = [];
    for (let i = 0; i < count; i++) {
      this.motes.push({
        x: rng() * 4000 - 2000,
        y: rng() * 2000 - 1000,
        drift: 0.5 + rng(),
        radius: 0.8 + rng() * 1.8,
        phase: rng() * Math.PI * 2,
      });
    }
  }

  /** Number of ambient motes. */
  get size(): number {
    return this.motes.length;
  }

  /**
   * Advance every mote by `dt` seconds, advected by the flow field at its
   * position (plus a slow per-mote drift so still water still drifts).
   * Positions wrap into the camera view box so the layer stays bounded.
   */
  update(
    dt: number,
    t: number,
    flow: FlowSampler,
    camera: Vec2,
    viewW: number,
    viewH: number,
  ): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const margin = 80;
    for (const m of this.motes) {
      const v = flow.sampleFlow(m.x, m.y, t);
      // Advect with the current, plus a gentle always-on drift so the layer
      // breathes even in dead-still water.
      m.x += (v.x * 0.6 + 6 * m.drift) * dt;
      m.y += (v.y * 0.6 - 3 * m.drift) * dt;
      // Wrap into the view box (camera-relative), with a margin.
      const minX = camera.x - margin;
      const minY = camera.y - margin;
      if (m.x > camera.x + viewW + margin) m.x = minX;
      else if (m.x < minX) m.x = camera.x + viewW + margin;
      if (m.y > camera.y + viewH + margin) m.y = minY;
      else if (m.y < minY) m.y = camera.y + viewH + margin;
    }
  }

  /**
   * Draw the motes: small circles with a seeded twinkle (alpha modulated by
   * a per-mote phase). Screen-space, so the caller has already set up the
   * world->screen transform via `worldToScreen`.
   */
  draw(
    g: CanvasRenderingContext2D,
    worldToScreen: (p: Vec2) => Vec2,
    t: number,
    zoom: number,
  ): void {
    g.save();
    for (const m of this.motes) {
      const twinkle = 0.5 + 0.5 * Math.sin(t * 2.2 + m.phase);
      const alpha = 0.12 + 0.22 * twinkle;
      const p = worldToScreen({ x: m.x, y: m.y });
      g.fillStyle = `rgba(191, 236, 255, ${alpha.toFixed(3)})`;
      g.beginPath();
      g.arc(p.x, p.y, Math.max(0.5, m.radius * zoom), 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }
}

/**
 * Door-reveal shimmer bursts: when a hidden door is scoured open, fire a
 * burst of expanding glints. Pure math, zero assets, deterministic given
 * the same seed and event times.
 */
export class ShimmerBursts {
  private readonly bursts: ShimmerBurst[] = [];
  private readonly rng: () => number;
  /** Maximum concurrent bursts (oldest are dropped beyond this). */
  private readonly maxBursts: number;

  constructor(seed = 'reef-shimmer', maxBursts = 12) {
    this.rng = mulberry32(hashStringToSeed(seed));
    this.maxBursts = maxBursts;
  }

  /** Number of live bursts. */
  get size(): number {
    return this.bursts.length;
  }

  /** Fire a burst at (x, y) at simulated time `t`. */
  fire(x: number, y: number, t: number, life = 0.9): void {
    const glints = 6 + Math.floor(this.rng() * 4); // 6..9 glints
    const jitter: number[] = [];
    for (let i = 0; i < glints; i++) jitter.push((this.rng() - 0.5) * 0.6);
    this.bursts.push({ x, y, t0: t, life, glints, jitter });
    if (this.bursts.length > this.maxBursts) this.bursts.shift();
  }

  /** Drop expired bursts (call once per frame). */
  prune(t: number): void {
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      if (b && t - b.t0 > b.life) this.bursts.splice(i, 1);
    }
  }

  /**
   * Draw every live burst: a ring of glints expanding outward and fading.
   * `worldToScreen` maps world -> screen; `zoom` scales the glint size.
   */
  draw(
    g: CanvasRenderingContext2D,
    worldToScreen: (p: Vec2) => Vec2,
    t: number,
    zoom: number,
  ): void {
    g.save();
    for (const b of this.bursts) {
      const age = (t - b.t0) / b.life;
      if (age < 0 || age > 1) continue;
      const fade = 1 - age; // linear fade-out
      const spread = 10 + 26 * age; // ring radius grows with age
      for (let i = 0; i < b.glints; i++) {
        const angle = (i / b.glints) * Math.PI * 2 + (b.jitter[i] ?? 0);
        const gx = b.x + Math.cos(angle) * spread;
        const gy = b.y + Math.sin(angle) * spread;
        const p = worldToScreen({ x: gx, y: gy });
        const alpha = 0.75 * fade;
        g.fillStyle = `rgba(255, 226, 160, ${alpha.toFixed(3)})`;
        g.beginPath();
        g.arc(p.x, p.y, Math.max(0.5, 2.2 * zoom * fade), 0, Math.PI * 2);
        g.fill();
      }
      // A soft central flash that fades fast.
      const c = worldToScreen({ x: b.x, y: b.y });
      g.fillStyle = `rgba(255, 240, 200, ${(0.5 * fade * fade).toFixed(3)})`;
      g.beginPath();
      g.arc(c.x, c.y, Math.max(0.5, 6 * zoom * fade), 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }
}