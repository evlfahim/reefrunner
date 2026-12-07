/**
 * WebAudio-synthesised sound cues for ReefRunner — zero binary assets.
 *
 * Every sound is generated from oscillators and noise buffers at play time:
 *
 *  - `bubble()`: a short rising sine "blub" (the runner's swim/jump cue);
 *  - `chime()`: a two-partial bell for a door being scoured open;
 *  - `reroute()`: a low descending sweep for a branch closing behind you.
 *
 * The module is defensive everywhere: it never throws when WebAudio is
 * unavailable (Node, SSR, locked autoplay), and every method is a no-op in
 * that case. Tests drive it with a stubbed `AudioContext` factory, so the
 * synthesis graph itself is fully covered without a browser.
 */

/** The subset of `AudioContext` this module uses (structural, stubbable). */
export interface AudioContextLike {
  currentTime: number;
  state: string;
  destination: AudioNode;
  createOscillator(): AudioNodeLike;
  createGain(): AudioNodeLike;
  createBufferSource(): AudioNodeLike;
  createBuffer(numChannels: number, length: number, sampleRate: number): AudioBufferLike;
  resume(): Promise<void>;
}

/** The subset of an audio node this module uses. */
export interface AudioNodeLike {
  connect(dest: unknown): unknown;
  start(when?: number): void;
  stop(when?: number): void;
  disconnect(): void;
}

/** The subset of a gain/param node this module uses. */
export interface AudioParamLike {
  value: number;
  setValueAtTime(v: number, when: number): void;
  exponentialRampToValueAtTime(v: number, when: number): void;
  linearRampToValueAtTime(v: number, when: number): void;
}

/** The subset of an oscillator node this module uses. */
export interface OscillatorNodeLike extends AudioNodeLike {
  type: string;
  frequency: AudioParamLike;
}

/** The subset of a buffer-source node this module uses. */
export interface BufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
}

/** The subset of a gain node this module uses. */
export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

/** The subset of an AudioBuffer this module uses. */
export interface AudioBufferLike {
  length: number;
  getChannelData(channel: number): Float32Array;
}

/** A factory that produces an `AudioContext` (defaults to `new AudioContext()`). */
export type AudioContextFactory = () => AudioContextLike | null;

/** Options for the cue synth. */
export interface ReefCuesOptions {
  /** Master volume in [0, 1]. Default 0.5. */
  volume?: number;
  /** Factory for the AudioContext (injectable for tests). */
  contextFactory?: AudioContextFactory;
}

/**
 * The synthesised cue bank. Lazily creates its AudioContext on first play
 * (browsers require a user gesture before audio may start; `resume()` is
 * called defensively and failures are ignored).
 */
export class ReefCues {
  readonly volume: number;
  private readonly contextFactory: AudioContextFactory;
  private ctx: AudioContextLike | null = null;
  private ctxFailed = false;

  constructor(options: ReefCuesOptions = {}) {
    const volume = options.volume ?? 0.5;
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new Error(`ReefCues: volume must be in [0, 1], got ${String(volume)}`);
    }
    this.volume = volume;
    this.contextFactory = options.contextFactory ?? defaultContextFactory;
  }

  /** True once the AudioContext has been created (or failed). */
  get started(): boolean {
    return this.ctx !== null;
  }

  /**
   * The bubble cue: a short rising sine "blub" (~0.18s). Used for swim
   * strokes and jumps.
   */
  bubble(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    const osc = ctx.createOscillator() as OscillatorNodeLike;
    const gain = ctx.createGain() as GainNodeLike;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, t0);
    osc.frequency.exponentialRampToValueAtTime(520, t0 + 0.12);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.6 * this.volume, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.2);
  }

  /**
   * The door chime: a two-partial bell (fundamental + a fifth above) with a
   * fast attack and ~0.6s decay. Fired when a hidden door is scoured open.
   */
  chime(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    for (const [freq, amp] of [
      [660, 0.5],
      [990, 0.25],
    ] as const) {
      const osc = ctx.createOscillator() as OscillatorNodeLike;
      const gain = ctx.createGain() as GainNodeLike;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(amp * this.volume, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.65);
    }
  }

  /**
   * The reroute cue: a low descending sweep (~0.4s) with a noise tail —
   * the branch you were heading for just closed behind you.
   */
  reroute(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    const osc = ctx.createOscillator() as OscillatorNodeLike;
    const gain = ctx.createGain() as GainNodeLike;
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(330, t0);
    osc.frequency.exponentialRampToValueAtTime(110, t0 + 0.35);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.5 * this.volume, t0 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.4);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.45);

    // Noise tail: a short burst of filtered white noise for the silt rush.
    const noise = ctx.createBufferSource() as BufferSourceNodeLike;
    const noiseGain = ctx.createGain() as GainNodeLike;
    const buffer = ctx.createBuffer(1, Math.floor(0.3 * 44100), 44100);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noise.buffer = buffer;
    noiseGain.gain.setValueAtTime(0.12 * this.volume, t0);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
    noise.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(t0);
    noise.stop(t0 + 0.32);
  }

  /**
   * Create (or resume) the AudioContext. Returns null when WebAudio is
   * unavailable or creation failed — every cue is then a silent no-op.
   */
  private ensure(): AudioContextLike | null {
    if (this.ctxFailed) return null;
    if (this.ctx) {
      // Best-effort resume if the browser suspended it (autoplay policy).
      void this.ctx.resume().catch(() => undefined);
      return this.ctx;
    }
    try {
      const ctx = this.contextFactory();
      if (!ctx) {
        this.ctxFailed = true;
        return null;
      }
      this.ctx = ctx;
      void ctx.resume().catch(() => undefined);
      return ctx;
    } catch {
      this.ctxFailed = true;
      return null;
    }
  }
}

/** The default factory: `new AudioContext()` when the browser has one. */
function defaultContextFactory(): AudioContextLike | null {
  const w = globalThis as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    return new (Ctor as new () => AudioContextLike)();
  } catch {
    return null;
  }
}