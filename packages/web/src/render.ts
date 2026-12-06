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
 *     visible — step 13 adds the full flow-arrow overlay on F);
 *  3. coral pillars;
 *  4. corridor doors: permanent ones shimmer, hidden ones stay invisible
 *     until the silt field reveals them (then they glow);
 *  5. the runner (interpolated) with a Surge meter ring;
 *  6. HUD: seed, distance, Surge, doors found.
 */

import type { Vec2 } from '@reefrunner/core';
import type { SimWorld } from '@reefrunner/core';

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
}

/** Renderer options. */
export interface RendererOptions {
  /** Pixels per world unit. Default 1. */
  zoom?: number;
  /** Camera lookahead in world units (runner sits this far left). Default 180. */
  lookahead?: number;
}

/** Resolved renderer options. */
export interface ResolvedRendererOptions {
  zoom: number;
  lookahead: number;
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

  constructor(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    options: RendererOptions = {},
  ) {
    const zoom = options.zoom ?? 1;
    const lookahead = options.lookahead ?? 180;
    if (!Number.isFinite(zoom) || zoom <= 0) {
      throw new Error(`ReefRenderer: zoom must be positive, got ${String(zoom)}`);
    }
    if (!Number.isFinite(lookahead) || lookahead < 0) {
      throw new Error(`ReefRenderer: lookahead must be >= 0, got ${String(lookahead)}`);
    }
    this.ctx = ctx;
    this.canvasEl = canvas;
    this.options = { zoom, lookahead };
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
    this.drawWater(g, frame.t);
    this.drawCurrentStreaks(g, world, frame);
    this.drawCoral(g, world, camera);
    this.drawDoors(g, world, camera, frame.t);
    this.drawRunner(g, world, frame, camera);
    this.drawHud(g, world, frame);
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
    const lines = [
      `seed ${world.level.seed}   dist ${snap.distance.toFixed(0)}   doors ${String(frame.doorsFound)}`,
      `surge ${(snap.surge * 100).toFixed(0)}%   ${world.runner.alive ? 'alive' : 'DOWN — press R to restart'}`,
      'arrows/W/S swim · space jump · shift dash · R restart',
    ];
    for (let i = 0; i < lines.length; i++) {
      g.fillText(lines[i] ?? '', 14, 22 + i * 18);
    }
    g.restore();
  }
}