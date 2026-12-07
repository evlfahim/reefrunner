/**
 * The Canvas2D renderer: zero-asset presentation of the deterministic core.
 *
 * Everything on screen is drawn from live world state — no sprites, no
 * textures, no binary assets. The camera follows the runner with a fixed
 * lookahead, and the runner itself is drawn at an interpolated position
 * between the previous and current fixed steps so motion stays smooth at
 * any refresh rate.
 *
 * Layers (back to front):
 *  1. water gradient + drifting light bands;
 *  2. the live current field as faint drifting streaklets (the mechanic made
 *     visible);
 *  3. coral pillars;
 *  4. corridor doors: permanent ones shimmer, hidden ones stay invisible
 *     until the silt field reveals them (then they glow);
 *  5. the runner (interpolated) with a Surge meter ring;
 *  6. readability aids (step 15):
 *     - the full flow-arrow overlay (toggle with F): arrowheads on a denser
 *       lattice, length + brightness scaled by local flow speed;
 *     - the pre-reroute telegraph (toggle with V, on by default): a 3-beat
 *       pulse ring around any hidden door whose silt density is within
 *       `telegraphBand` of the reveal/close threshold — the current is
 *       turning, the corridor is about to change;
 *     - a slow-mo vignette + label while Shift is held;
 *  7. HUD: seed, distance, Surge, doors found, aid hints.
 */

import type { Vec2 } from '@reefrunner/core';
import type { SimWorld } from '@reefrunner/core';
import { ParticleLayer, ShimmerBursts } from './particles.js';

/** What the renderer needs each frame. */
export interface RenderFrame {
  /** Interpolated runner position (world units). */
  runnerPos: Vec2;
  /** Interpolated runner velocity (world units/s). */
  runnerVel: Vec2;
  /** Interpolation alpha in [0, 1) (diagnostics/HUD). */
  alpha: number;
  /** Simulated time at the last fixed step (seconds). */
  t: number;
  /** Doors found so far (non-permanent doors opened at least once). */
  doorsFound: number;
  /** Draw the full flow-arrow overlay (F toggle). */
  overlay?: boolean;
  /** Draw the slow-mo vignette + label (Shift hold). */
  slowMo?: boolean;
  /** Draw the pre-reroute telegraph pulses (V toggle). */
  telegraph?: boolean;
  /**
   * Screen-shake magnitude in screen pixels (reroute cue). The renderer
   * decays it internally; the shell sets it when a corridor event fires.
   */
  shake?: number;
}

/** Renderer options. */
export interface RendererOptions {
  /** Pixels per world unit. Default 1. */
  zoom?: number;
  /** Camera lookahead in world units (runner sits this far left). Default 180. */
  lookahead?: number;
  /**
   * Silt-density band (above the reveal threshold) inside which a hidden
   * door telegraphs an imminent reroute. Default 0.12.
   */
  telegraphBand?: number;
  /** Seed for the deterministic particle spawn. Default 'reef'. */
  particleSeed?: string;
}

/** Resolved renderer options. */
export interface ResolvedRendererOptions {
  zoom: number;
  lookahead: number;
  telegraphBand: number;
  particleSeed: string;
}

/**
 * Draws the reef. Pure presentation: reads the world, never mutates it.
 */
export class ReefRenderer {
  readonly options: ResolvedRendererOptions;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvasEl: HTMLCanvasElement;
  private width = 0;
  private height = 0;

  /** Ambient drifting motes (zero-asset particle layer). */
  readonly particles: ParticleLayer;
  /** Door-reveal shimmer bursts. */
  readonly shimmers: ShimmerBursts;
  /** Current screen-shake magnitude in screen pixels (decays per frame). */
  private shakeMag = 0;
  /** Last simulated time seen by `draw` (shake decay clock). */
  private lastDrawT = 0;

  constructor(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    options: RendererOptions = {},
  ) {
    const zoom = options.zoom ?? 1;
    const lookahead = options.lookahead ?? 180;
    const telegraphBand = options.telegraphBand ?? 0.12;
    const particleSeed = options.particleSeed ?? 'reef';
    if (!Number.isFinite(zoom) || zoom <= 0) {
      throw new Error(`ReefRenderer: zoom must be positive, got ${String(zoom)}`);
    }
    if (!Number.isFinite(lookahead) || lookahead < 0) {
      throw new Error(`ReefRenderer: lookahead must be >= 0, got ${String(lookahead)}`);
    }
    if (!Number.isFinite(telegraphBand) || telegraphBand <= 0 || telegraphBand > 1) {
      throw new Error(`ReefRenderer: telegraphBand must be in (0, 1], got ${String(telegraphBand)}`);
    }
    this.ctx = ctx;
    this.canvasEl = canvas;
    this.options = { zoom, lookahead, telegraphBand, particleSeed };
    this.particles = new ParticleLayer({ seed: `${particleSeed}-motes` });
    this.shimmers = new ShimmerBursts(`${particleSeed}-shimmer`);
  }

  /**
   * Trigger a light screen shake (reroute cue). Magnitude is in screen
   * pixels and decays exponentially with simulated time; repeated triggers
   * take the max so rapid events do not stack into a seizure.
   */
  addShake(magnitude: number): void {
    if (!Number.isFinite(magnitude) || magnitude <= 0) return;
    this.shakeMag = Math.min(14, Math.max(this.shakeMag, magnitude));
  }

  /** Current shake magnitude (diagnostics/tests). */
  get shake(): number {
    return this.shakeMag;
  }

  /** Fire a door-reveal shimmer burst at a door's world position. */
  fireShimmer(x: number, y: number, t: number): void {
    this.shimmers.fire(x, y, t);
  }

  /** The canvas this renderer draws into. */
  get canvas(): HTMLCanvasElement {
    return this.canvasEl;
  }

  /** Current canvas backing-store size in CSS pixels. */
  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /**
   * Resize the backing store to the canvas's CSS size (device-pixel aware)
   * and remember the logical size. Call once per frame before drawing.
   */
  syncSize(): void {
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
  }

  /** World -> screen transform for a point, given the camera. */
  worldToScreen(p: Vec2, camera: Vec2): Vec2 {
    const { zoom } = this.options;
    return {
      x: (p.x - camera.x) * zoom + this.width * 0.35,
      y: (p.y - camera.y) * zoom + this.height * 0.5,
    };
  }

  /** Camera position that keeps the runner at the lookahead point. */
  cameraFor(runnerPos: Vec2): Vec2 {
    return { x: runnerPos.x - this.options.lookahead, y: runnerPos.y };
  }

  /** Draw one full frame. */
  draw(world: SimWorld, frame: RenderFrame): void {
    const g = this.ctx;
    const camera = this.cameraFor(frame.runnerPos);

    // Screen shake (reroute cue): decay with simulated time, then offset the
    // whole scene by a deterministic jitter derived from the shake phase.
    const dt = Math.max(0, frame.t - this.lastDrawT);
    this.lastDrawT = frame.t;
    if (frame.shake !== undefined && Number.isFinite(frame.shake) && frame.shake > 0) {
      this.shakeMag = Math.min(14, Math.max(this.shakeMag, frame.shake));
    }
    this.shakeMag *= Math.exp(-6 * dt);
    if (this.shakeMag < 0.1) this.shakeMag = 0;
    const shakeX = this.shakeMag * Math.sin(frame.t * 61.7);
    const shakeY = this.shakeMag * 0.7 * Math.cos(frame.t * 47.3);

    // Advance the ambient particle layer with the live current field.
    this.particles.update(dt, frame.t, world.flow, camera, this.width / this.options.zoom, this.height / this.options.zoom);
    this.shimmers.prune(frame.t);

    g.save();
    if (this.shakeMag > 0) g.translate(shakeX, shakeY);
    this.drawWater(g, frame.t);
    this.particles.draw(g, (p) => this.worldToScreen(p, camera), frame.t, this.options.zoom);
    this.drawCurrentStreaks(g, world, frame);
    this.drawCoral(g, world, camera);
    this.drawDoors(g, world, camera, frame.t);
    this.shimmers.draw(g, (p) => this.worldToScreen(p, camera), frame.t, this.options.zoom);
    this.drawRunner(g, world, frame, camera);
    if (frame.overlay) this.drawFlowArrows(g, world, frame);
    if (frame.telegraph !== false) this.drawTelegraph(g, world, camera, frame.t);
    if (frame.slowMo) this.drawSlowMo(g, frame.t);
    this.drawHud(g, world, frame);
    g.restore();
  }

  // -- layers ---------------------------------------------------------------

  private drawWater(g: CanvasRenderingContext2D, t: number): void {
    const grad = g.createLinearGradient(0, 0, 0, this.height);
    grad.addColorStop(0, '#06283d');
    grad.addColorStop(0.6, '#041a2b');
    grad.addColorStop(1, '#020e18');
    g.fillStyle = grad;
    g.fillRect(0, 0, this.width, this.height);

    // Drifting light bands: cheap, deterministic, zero-asset "god rays".
    g.save();
    g.globalAlpha = 0.05;
    g.fillStyle = '#9fe8ff';
    for (let i = 0; i < 5; i++) {
      const x = ((i * 331 + t * 24) % (this.width + 400)) - 200;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x + 90, 0);
      g.lineTo(x - 60, this.height);
      g.lineTo(x - 150, this.height);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  /**
   * The current field as faint streaklets: short line segments along the
   * local flow direction on a coarse screen-space lattice. This is the
   * mechanic made visible — read the flow instead of tapping blindly.
   */
  private drawCurrentStreaks(
    g: CanvasRenderingContext2D,
    world: SimWorld,
    frame: RenderFrame,
  ): void {
    const { zoom } = this.options;
    const spacing = 64;
    g.save();
    g.strokeStyle = 'rgba(127, 216, 232, 0.28)';
    g.lineWidth = 1;
    g.beginPath();
    for (let sy = spacing / 2; sy < this.height; sy += spacing) {
      for (let sx = spacing / 2; sx < this.width; sx += spacing) {
        // Screen -> world.
        const wx = (sx - this.width * 0.35) / zoom + frame.runnerPos.x - this.options.lookahead;
        const wy = (sy - this.height * 0.5) / zoom + frame.runnerPos.y;
        const v = world.flow.sampleFlow(wx, wy, frame.t);
        const speed = Math.hypot(v.x, v.y);
        if (speed < 1e-6) continue;
        const len = Math.min(18, 4 + speed * 0.12) * zoom;
        const nx = (v.x / speed) * len * 0.5;
        const ny = (v.y / speed) * len * 0.5;
        g.moveTo(sx - nx, sy - ny);
        g.lineTo(sx + nx, sy + ny);
      }
    }
    g.stroke();
    g.restore();
  }

  /**
   * The full flow-arrow overlay (F toggle): a denser lattice of arrows with
   * arrowheads, length and brightness scaled by local flow speed. This is
   * the readability tool for reading the current before committing to a
   * line — hold Shift alongside it for slow-mo.
   */
  private drawFlowArrows(g: CanvasRenderingContext2D, world: SimWorld, frame: RenderFrame): void {
    const { zoom } = this.options;
    const spacing = 48;
    g.save();
    g.lineWidth = 1.5 * zoom;
    for (let sy = spacing / 2; sy < this.height; sy += spacing) {
      for (let sx = spacing / 2; sx < this.width; sx += spacing) {
        // Screen -> world.
        const wx = (sx - this.width * 0.35) / zoom + frame.runnerPos.x - this.options.lookahead;
        const wy = (sy - this.height * 0.5) / zoom + frame.runnerPos.y;
        const v = world.flow.sampleFlow(wx, wy, frame.t);
        const speed = Math.hypot(v.x, v.y);
        if (speed < 1e-6) continue;
        // Length and brightness scale with speed (clamped so the overlay
        // stays readable in fast water).
        const norm = Math.min(1, speed / 120);
        const len = (10 + 16 * norm) * zoom;
        const ux = v.x / speed;
        const uy = v.y / speed;
        const tail = { x: sx - ux * len * 0.5, y: sy - uy * len * 0.5 };
        const head = { x: sx + ux * len * 0.5, y: sy + uy * len * 0.5 };
        const alpha = 0.35 + 0.55 * norm;
        g.strokeStyle = `rgba(159, 232, 255, ${alpha.toFixed(3)})`;
        g.fillStyle = `rgba(159, 232, 255, ${alpha.toFixed(3)})`;
        // Shaft.
        g.beginPath();
        g.moveTo(tail.x, tail.y);
        g.lineTo(head.x, head.y);
        g.stroke();
        // Arrowhead: two short strokes angled back from the head.
        const headLen = 5 * zoom;
        const wing = 0.5; // radians-ish spread
        g.beginPath();
        g.moveTo(head.x, head.y);
        g.lineTo(head.x - headLen * (ux * Math.cos(wing) - uy * Math.sin(wing)), head.y - headLen * (uy * Math.cos(wing) + ux * Math.sin(wing)));
        g.moveTo(head.x, head.y);
        g.lineTo(head.x - headLen * (ux * Math.cos(wing) + uy * Math.sin(wing)), head.y - headLen * (uy * Math.cos(wing) - ux * Math.sin(wing)));
        g.stroke();
      }
    }
    g.restore();
  }

  private drawCoral(g: CanvasRenderingContext2D, world: SimWorld, camera: Vec2): void {
    const { zoom } = this.options;
    g.save();
    for (const o of world.obstacles) {
      // Cull off-screen pillars.
      if (o.x + o.w < camera.x - 100 || o.x > camera.x + this.width / zoom + 100) continue;
      const p = this.worldToScreen({ x: o.x, y: o.y }, camera);
      g.fillStyle = '#1d4e5f';
      g.strokeStyle = '#2e7d8f';
      g.lineWidth = 2;
      g.beginPath();
      g.roundRect(p.x, p.y, o.w * zoom, o.h * zoom, 6 * zoom);
      g.fill();
      g.stroke();
    }
    g.restore();
  }

  /**
   * Doors: permanent ones always shimmer; hidden ones are invisible until
   * the silt field reveals them, then glow with a shimmer keyed to time.
   */
  private drawDoors(
    g: CanvasRenderingContext2D,
    world: SimWorld,
    camera: Vec2,
    t: number,
  ): void {
    const { zoom } = this.options;
    g.save();
    for (const door of world.level.doors) {
      if (door.x < camera.x - 60 || door.x > camera.x + this.width / zoom + 60) continue;
      const p = this.worldToScreen({ x: door.x, y: door.y }, camera);
      const revealed = door.alwaysOpen || world.silt.isDoorRevealed(door);
      if (!revealed) continue; // hidden doors are invisible under silt
      const shimmer = 0.55 + 0.45 * Math.sin(t * 6 + door.x * 0.01);
      g.strokeStyle = door.alwaysOpen
        ? `rgba(159, 232, 255, ${(0.5 * shimmer).toFixed(3)})`
        : `rgba(255, 214, 130, ${(0.85 * shimmer).toFixed(3)})`;
      g.lineWidth = 3 * zoom;
      g.beginPath();
      g.moveTo(p.x, p.y - 26 * zoom);
      g.lineTo(p.x, p.y + 26 * zoom);
      g.stroke();
      // Small knob so doors read as doors, not walls.
      g.fillStyle = door.alwaysOpen ? '#9fe8ff' : '#ffd682';
      g.beginPath();
      g.arc(p.x, p.y, 3.5 * zoom, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  /**
   * The pre-reroute telegraph (V toggle, on by default): hidden doors whose
   * silt density sits within `telegraphBand` of the reveal threshold pulse
   * with a 3-beat ring — the current is scouring hard and the corridor is
   * about to change. Doors already open but close to re-burying pulse too
   * (the branch you are heading for may close behind you).
   */
  private drawTelegraph(
    g: CanvasRenderingContext2D,
    world: SimWorld,
    camera: Vec2,
    t: number,
  ): void {
    const { zoom, telegraphBand } = this.options;
    const revealThreshold = world.silt.config.revealThreshold;
    const closeThreshold = world.corridor.config.closeThreshold;
    const beat = (t * 3) % 1; // 3 beats per second
    const pulse = 0.5 + 0.5 * Math.sin(beat * Math.PI * 2);
    g.save();
    for (const door of world.level.doors) {
      if (door.alwaysOpen) continue; // main channel never reroutes
      if (door.x < camera.x - 60 || door.x > camera.x + this.width / zoom + 60) continue;
      const density = world.silt.densityAt(door);
      const open = world.corridor.isOpen(door.id);
      // Telegraph when the door is about to open (density just above the
      // reveal threshold) or about to close (density just below the close
      // threshold).
      const nearOpen = !open && density >= revealThreshold && density < revealThreshold + telegraphBand;
      const nearClose = open && density > closeThreshold - telegraphBand && density <= closeThreshold;
      if (!nearOpen && !nearClose) continue;
      const p = this.worldToScreen({ x: door.x, y: door.y }, camera);
      const r = (14 + 10 * pulse) * zoom;
      g.strokeStyle = nearOpen
        ? `rgba(255, 214, 130, ${(0.35 + 0.5 * pulse).toFixed(3)})`
        : `rgba(255, 143, 107, ${(0.35 + 0.5 * pulse).toFixed(3)})`;
      g.lineWidth = 2 * zoom;
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.stroke();
    }
    g.restore();
  }

  /**
   * The slow-mo indicator (Shift hold): a cool vignette plus a label. The
   * simulation itself runs at quarter speed (the shell scales the loop's
   * frame time), so this layer just marks the state on screen.
   */
  private drawSlowMo(g: CanvasRenderingContext2D, t: number): void {
    g.save();
    const grad = g.createRadialGradient(
      this.width / 2,
      this.height / 2,
      Math.min(this.width, this.height) * 0.3,
      this.width / 2,
      this.height / 2,
      Math.max(this.width, this.height) * 0.75,
    );
    grad.addColorStop(0, 'rgba(80, 160, 220, 0)');
    grad.addColorStop(1, 'rgba(80, 160, 220, 0.28)');
    g.fillStyle = grad;
    g.fillRect(0, 0, this.width, this.height);
    g.fillStyle = 'rgba(159, 232, 255, 0.9)';
    g.font = 'bold 14px monospace';
    const blink = 0.6 + 0.4 * Math.sin(t * 8);
    g.globalAlpha = blink;
    g.fillText('SLOW-MO — reading the current', 14, this.height - 16);
    g.restore();
  }

  private drawRunner(
    g: CanvasRenderingContext2D,
    world: SimWorld,
    frame: RenderFrame,
    camera: Vec2,
  ): void {
    const { zoom } = this.options;
    const p = this.worldToScreen(frame.runnerPos, camera);
    const r = world.runner.config.radius * zoom;

    g.save();
    // Body.
    g.fillStyle = world.runner.alive ? '#ff8f6b' : '#6b7280';
    g.beginPath();
    g.arc(p.x, p.y, r, 0, Math.PI * 2);
    g.fill();

    // Facing: nose toward the velocity direction.
    const speed = Math.hypot(frame.runnerVel.x, frame.runnerVel.y);
    if (speed > 1e-6) {
      g.fillStyle = '#ffd9c9';
      g.beginPath();
      g.arc(p.x + (frame.runnerVel.x / speed) * r * 0.55, p.y + (frame.runnerVel.y / speed) * r * 0.55, r * 0.32, 0, Math.PI * 2);
      g.fill();
    }

    // Surge meter ring: arc length = surge, colour shifts with the meter.
    const surge = world.runner.surge;
    g.strokeStyle = surge >= world.runner.config.coralSurgeCost ? '#7ef0c1' : '#f0c97e';
    g.lineWidth = 3 * zoom;
    g.beginPath();
    g.arc(p.x, p.y, r + 5 * zoom, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * surge);
    g.stroke();
    g.restore();
  }

  private drawHud(g: CanvasRenderingContext2D, world: SimWorld, frame: RenderFrame): void {
    g.save();
    g.fillStyle = 'rgba(223, 244, 250, 0.9)';
    g.font = '13px monospace';
    const snap = world.runner.snapshot();
    const overlay = frame.overlay ? 'ON' : 'off';
    const telegraph = frame.telegraph !== false ? 'ON' : 'off';
    const lines = [
      `seed ${world.level.seed}   dist ${snap.distance.toFixed(0)}   doors ${String(frame.doorsFound)}`,
      `surge ${(snap.surge * 100).toFixed(0)}%   ${world.runner.alive ? 'alive' : 'DOWN — press R to restart'}`,
      'arrows/W/S swim · space jump · shift dash+slow-mo · R restart',
      `F flow-arrows ${overlay} · V telegraph ${telegraph}`,
    ];
    for (let i = 0; i < lines.length; i++) {
      g.fillText(lines[i] ?? '', 14, 22 + i * 18);
    }
    g.restore();
  }
}