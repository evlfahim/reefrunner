import { describe, expect, it } from 'vitest';
import {
  ReplayRecorder,
  parseReplay,
  replay,
  snapshotHash,
  createRunner,
  createFlowField,
  generateCoral,
  FIXED_DT,
} from '../src/index.js';
import type { RunnerInput } from '../src/index.js';

/**
 * A deterministic "player": jumps on a beat, dashes on another, and holds
 * up/down in between — enough input variety to exercise every input flag.
 */
function scriptedInput(t: number, step: number): RunnerInput {
  return {
    jump: step % 97 === 0,
    dash: step % 211 === 0,
    up: step % 53 < 10,
    down: step % 71 >= 60,
  };
}

/** Run a recorder for `seconds` with the scripted input. */
function recordRun(seed: string, seconds: number): ReplayRecorder {
  const rec = new ReplayRecorder(seed);
  rec.stepSeconds(seconds, scriptedInput);
  return rec;
}

describe('replay recorder', () => {
  it('records a 30s run and replays it to the exact same snapshot hash', () => {
    const rec = recordRun('reef-7', 30);
    expect(rec.frameCount).toBe(Math.round(30 / FIXED_DT));

    const expectedHash = rec.finalHash();
    const result = replay(rec.recording(), expectedHash);

    expect(result.ok).toBe(true);
    expect(result.actualHash).toBe(expectedHash);
    expect(result.steps).toBe(1800);
    expect(result.duration).toBeCloseTo(30, 9);
    expect(result.error).toBeUndefined();
  });

  it('a replay round-trips through JSON (the shareable string form)', () => {
    const rec = recordRun('json-roundtrip', 10);
    const json = rec.toJSON();
    const parsed = parseReplay(json);
    const result = replay(parsed, rec.finalHash());
    expect(result.ok).toBe(true);
    // The recording is pure data: re-serialising it is byte-identical.
    expect(JSON.stringify(parsed)).toBe(json);
  });

  it('a tampered input log fails verification with mismatched hashes', () => {
    const rec = recordRun('tamper', 10);
    const expectedHash = rec.finalHash();

    const recording = rec.recording();
    // Flip a mid-run dash: the replayed run must diverge.
    const mid = Math.floor(recording.frames.length / 2);
    const frame = recording.frames[mid];
    if (frame) frame.input.dash = !frame.input.dash;

    const result = replay(recording, expectedHash);
    expect(result.ok).toBe(false);
    expect(result.actualHash).not.toBe(expectedHash);
    expect(result.error).toBeDefined();
  });

  it('a different seed fails verification against the original hash', () => {
    const rec = recordRun('seed-a', 10);
    const expectedHash = rec.finalHash();

    const recording = rec.recording();
    recording.seed = 'seed-b';

    const result = replay(recording, expectedHash);
    expect(result.ok).toBe(false);
    expect(result.actualHash).not.toBe(expectedHash);
  });

  it('an empty recording replays to the initial snapshot hash', () => {
    const rec = new ReplayRecorder('empty-run');
    const result = replay(rec.recording(), rec.finalHash());
    expect(result.ok).toBe(true);
    expect(result.steps).toBe(0);
    expect(result.duration).toBe(0);

    // The initial hash matches a fresh runner's snapshot.
    const fresh = createRunner({}, 'empty-run');
    expect(snapshotHash(fresh.snapshot())).toBe(rec.finalHash());
  });

  it('replays a run that dies mid-way (dead runners freeze deterministically)', () => {
    // A runner that never dodges the coral dies; the death must replay too.
    const rec = new ReplayRecorder('death-run', {
      runnerConfig: { surgeGainRate: 0, surgeDrainRate: 0 },
    });
    rec.stepSeconds(60); // no input: cruise straight into the reef
    const snap = rec.liveRunner.snapshot();
    expect(snap.alive).toBe(false);

    const result = replay(rec.recording(), rec.finalHash());
    expect(result.ok).toBe(true);
  });

  it('replays with custom flow/runner/coral configs faithfully', () => {
    const rec = new ReplayRecorder('custom-configs', {
      flowConfig: { flowStrength: 1.7, eddyCount: 3, eddyRadius: 200 },
      runnerConfig: { cruiseSpeed: 160, advectionRate: 4, drag: 1.2 },
      coralConfig: { count: 25, spacing: 200 },
    });
    rec.stepSeconds(20, scriptedInput);

    const result = replay(rec.recording(), rec.finalHash());
    expect(result.ok).toBe(true);
  });

  it('rejects structurally invalid recordings loudly', () => {
    const rec = recordRun('invalid', 2);
    const base = rec.recording();

    // Non-contiguous step indices.
    const brokenStep = rec.recording();
    const f0 = brokenStep.frames[0];
    if (f0) f0.step = 5;
    expect(() => replay(brokenStep, 'x')).toThrow(/contiguous/);

    // Non-increasing times.
    const brokenT = rec.recording();
    const f1 = brokenT.frames[1];
    if (f1) f1.t = 0;
    expect(() => replay(brokenT, 'x')).toThrow(/strictly increasing/);

    // Bad version (cast through unknown: the runtime check must catch it).
    const brokenVersion = rec.recording();
    (brokenVersion as unknown as { version: number }).version = 2;
    expect(() => replay(brokenVersion, 'x')).toThrow(/version/);

    // Empty expected hash.
    expect(() => replay(base, '')).toThrow(/expectedHash/);
  });

  it('snapshotHash is stable and sensitive', () => {
    const rec = new ReplayRecorder('hash-check');
    const snap = rec.liveRunner.snapshot();
    expect(snapshotHash(snap)).toBe(snapshotHash({ ...snap, pos: { ...snap.pos } }));
    expect(snapshotHash(snap)).not.toBe(
      snapshotHash({ ...snap, pos: { x: snap.pos.x + 1e-9, y: snap.pos.y } }),
    );
    // 8 hex chars.
    expect(snapshotHash(snap)).toMatch(/^[0-9a-f]{8}$/);
  });

  it('the recorder world matches a hand-built world from the same seed', () => {
    // Cross-check: the recorder's flow/coral construction is identical to
    // building them directly, so an external harness can reproduce the run.
    const rec = recordRun('cross-check', 5);
    const flow = createFlowField(rec.seed, rec.flowConfig);
    const runner = createRunner(rec.runnerConfig, rec.seed);
    const coral = generateCoral(rec.seed, rec.coralConfig);
    for (let i = 0; i < rec.frameCount; i++) {
      const frame = rec.recording().frames[i];
      if (!frame) throw new Error('missing frame');
      runner.step(FIXED_DT, frame.t, flow, frame.input, coral);
    }
    expect(snapshotHash(runner.snapshot())).toBe(rec.finalHash());
  });
});