/**
 * Deterministic replay recorder and verifier.
 *
 * A replay is pure data: the seed, the configs that shaped the world, the
 * fixed timestep, and a timestamped log of per-step inputs. Because the
 * whole core is a pure function of (seed, config, dt sequence, input
 * sequence), re-running the recorded inputs through a freshly built world
 * reproduces the run bitwise — so every bug is reproducible from a short
 * string, offline, with no server.
 *
 * Usage:
 *   const rec = new ReplayRecorder('reef-7');
 *   for (let i = 0; i < 1800; i++) rec.step(inputFor(i));
 *   const expected = rec.finalHash();          // or rec.toJSON()
 *   const result = replay(rec.recording(), expected);
 *   result.ok === true;
 */

import { hashStringToSeed } from './math.js';
import { FlowField } from './flow.js';
import type { FlowConfig } from './flow.js';
import { Runner, generateCoral } from './runner.js';
import type {
  CoralGenConfig,
  CoralObstacle,
  RunnerConfig,
  RunnerInput,
  RunnerSnapshot,
} from './runner.js';
import { FIXED_DT } from './index.js';

/** One recorded step: which step it was, its sim time, and the input. */
export interface ReplayFrame {
  /** Zero-based step index (frames must be contiguous from 0). */
  step: number;
  /** Simulated time at the END of this step, in seconds. */
  t: number;
  /** The input applied on this step (booleans only, no undefined). */
  input: NormalizedRunnerInput;
}

/** RunnerInput with every flag resolved to a boolean (stable JSON shape). */
export interface NormalizedRunnerInput {
  jump: boolean;
  dash: boolean;
  up: boolean;
  down: boolean;
}

/** The full, serialisable replay recording. */
export interface ReplayRecording {
  /** Recording format version. */
  version: 1;
  /** The seed the world was built from (string form, for human sharing). */
  seed: string;
  /** Flow field config used to build the world. */
  flowConfig: FlowConfig;
  /** Runner physics config used to build the runner. */
  runnerConfig: RunnerConfig;
  /** Coral generator config used to build the reef. */
  coralConfig: CoralGenConfig;
  /** Fixed timestep (seconds) every frame was stepped at. */
  dt: number;
  /** The timestamped input log. */
  frames: ReplayFrame[];
}

/** Outcome of verifying a replay against an expected snapshot hash. */
export interface ReplayResult {
  /** True when the replayed run reproduces the expected hash exactly. */
  ok: boolean;
  /** Hash the replayed run produced. */
  actualHash: string;
  /** Hash the replay was checked against (echoed back). */
  expectedHash: string;
  /** Number of frames replayed. */
  steps: number;
  /** Simulated duration in seconds (last frame's t). */
  duration: number;
  /** Why the replay failed (only present when ok is false). */
  error?: string;
}

/** Options for building a ReplayRecorder's world. */
export interface ReplayRecorderOptions {
  /** Flow field config. */
  flowConfig?: FlowConfig;
  /** Runner physics config. */
  runnerConfig?: RunnerConfig;
  /** Coral generator config. */
  coralConfig?: CoralGenConfig;
}

/**
 * Records a run: builds the world from (seed, configs), steps it at the
 * fixed timestep, and logs every input. The recorder owns the live world,
 * so `rec.runner` can be inspected while recording.
 */
export class ReplayRecorder {
  readonly seed: string;
  readonly flowConfig: FlowConfig;
  readonly runnerConfig: RunnerConfig;
  readonly coralConfig: CoralGenConfig;
  readonly dt: number;

  private readonly runner: Runner;
  private readonly flow: FlowField;
  private readonly obstacles: readonly CoralObstacle[];
  private readonly frames: ReplayFrame[] = [];
  private time: number;

  constructor(seed: string | number, options: ReplayRecorderOptions = {}) {
    this.seed = typeof seed === 'string' ? seed : String(seed);
    this.flowConfig = { ...(options.flowConfig ?? {}) };
    this.runnerConfig = { ...(options.runnerConfig ?? {}) };
    this.coralConfig = { ...(options.coralConfig ?? {}) };
    this.dt = FIXED_DT;
    this.flow = new FlowField(this.seed, this.flowConfig);
    this.runner = new Runner(this.runnerConfig, this.seed);
    this.obstacles = generateCoral(this.seed, this.coralConfig);
    this.time = 0;
  }

  /** The live runner being recorded (inspect freely; it is deterministic). */
  get liveRunner(): Runner {
    return this.runner;
  }

  /** Simulated time so far, in seconds. */
  get t(): number {
    return this.time;
  }

  /** Number of frames recorded so far. */
  get frameCount(): number {
    return this.frames.length;
  }

  /**
   * Advance the recorded world by one fixed step with the given input,
   * appending the normalised input to the log. Returns the runner's
   * snapshot after the step.
   */
  step(input: RunnerInput = {}): RunnerSnapshot {
    this.time += this.dt;
    this.runner.step(this.dt, this.time, this.flow, input, this.obstacles);
    this.frames.push({
      step: this.frames.length,
      t: this.time,
      input: normalizeInput(input),
    });
    return this.runner.snapshot();
  }

  /**
   * Convenience: record `seconds` of play, asking `inputFor` for the input
   * on each step (t is the time at the END of the step).
   */
  stepSeconds(seconds: number, inputFor?: (t: number, step: number) => RunnerInput): void {
    const steps = Math.round(seconds / this.dt);
    for (let i = 0; i < steps; i++) {
      const t = (i + 1) * this.dt;
      this.step(inputFor ? inputFor(t, i) : {});
    }
  }

  /** The complete recording as a plain, serialisable object. */
  recording(): ReplayRecording {
    return {
      version: 1,
      seed: this.seed,
      flowConfig: { ...this.flowConfig },
      runnerConfig: { ...this.runnerConfig },
      coralConfig: { ...this.coralConfig },
      dt: this.dt,
      frames: this.frames.map((f) => ({
        step: f.step,
        t: f.t,
        input: { ...f.input },
      })),
    };
  }

  /** The recording as a JSON string (this is the shareable "200-char" form). */
  toJSON(): string {
    return JSON.stringify(this.recording());
  }

  /** FNV-1a hash of the final snapshot — the replay's fingerprint. */
  finalHash(): string {
    return snapshotHash(this.runner.snapshot());
  }
}

/**
 * Verify a recording: rebuild the world from the recording's own seed and
 * configs, replay every logged input, and compare the final snapshot hash
 * against `expectedHash`. Never throws on a mismatch — the result says ok
 * or not, with the offending hashes. (It DOES throw on a structurally
 * invalid recording, since that is a bug, not a mismatch.)
 */
export function replay(recording: ReplayRecording, expectedHash: string): ReplayResult {
  validateRecording(recording);
  if (typeof expectedHash !== 'string' || expectedHash.length === 0) {
    throw new Error('replay: expectedHash must be a non-empty string');
  }

  const flow = new FlowField(recording.seed, recording.flowConfig);
  const runner = new Runner(recording.runnerConfig, recording.seed);
  const obstacles = generateCoral(recording.seed, recording.coralConfig);

  for (const frame of recording.frames) {
    runner.step(recording.dt, frame.t, flow, frame.input, obstacles);
  }

  const actualHash = snapshotHash(runner.snapshot());
  const duration = recording.frames.length > 0
    ? (recording.frames[recording.frames.length - 1] as ReplayFrame).t
    : 0;

  return {
    ok: actualHash === expectedHash,
    actualHash,
    expectedHash,
    steps: recording.frames.length,
    duration,
    ...(actualHash === expectedHash ? {} : { error: 'snapshot hash mismatch' }),
  };
}

/**
 * FNV-1a (32-bit) hash of a runner snapshot, hex-encoded. Deterministic
 * across platforms: it hashes the canonical JSON of the snapshot, whose
 * number formatting is IEEE-754 round-trip stable in JS.
 */
export function snapshotHash(snap: RunnerSnapshot): string {
  const bytes = new TextEncoder().encode(JSON.stringify(snap));
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i] as number;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Parse a recording from its JSON string form, with validation. */
export function parseReplay(json: string): ReplayRecording {
  const parsed: unknown = JSON.parse(json);
  validateRecording(parsed as ReplayRecording);
  return parsed as ReplayRecording;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** Resolve optional flags to booleans so the recorded JSON shape is stable. */
function normalizeInput(input: RunnerInput): NormalizedRunnerInput {
  return {
    jump: input.jump === true,
    dash: input.dash === true,
    up: input.up === true,
    down: input.down === true,
  };
}

/** Loud structural validation of a recording (bug, not mismatch). */
function validateRecording(rec: ReplayRecording): void {
  // Runtime guard: callers may hand us anything (e.g. JSON.parse output).
  const raw = rec as unknown;
  if (raw === null || typeof raw !== 'object') {
    throw new Error('replay: recording must be an object');
  }
  // The version literal is typed as `1`, but unvalidated JSON can carry
  // anything, so this runtime check is load-bearing.
  if ((rec.version as number) !== 1) {
    throw new Error(`replay: unsupported recording version ${String(rec.version)}`);
  }
  if (typeof rec.seed !== 'string' || rec.seed.length === 0) {
    throw new Error('replay: recording seed must be a non-empty string');
  }
  if (!Number.isFinite(rec.dt) || rec.dt <= 0) {
    throw new Error('replay: recording dt must be a positive finite number');
  }
  if (!Array.isArray(rec.frames)) {
    throw new Error('replay: recording frames must be an array');
  }
  let prevT = 0;
  for (let i = 0; i < rec.frames.length; i++) {
    const f = rec.frames[i] as ReplayFrame;
    if (f.step !== i) {
      throw new Error(`replay: frame ${String(i)} has step index ${String(f.step)} (must be contiguous from 0)`);
    }
    if (!Number.isFinite(f.t) || f.t <= prevT) {
      throw new Error(`replay: frame ${String(i)} time ${String(f.t)} must be strictly increasing`);
    }
    prevT = f.t;
  }
  // Seed provenance check: the string seed must hash consistently.
  hashStringToSeed(rec.seed);
}