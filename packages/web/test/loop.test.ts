/**
 * Tests for the web shell's DOM-free pieces: the fixed-timestep loop with
 * interpolation and the keyboard/pointer -> core input mapping.
 *
 * The loop is driven with injected frame schedulers and clocks, so these
 * tests are fully deterministic and need no browser.
 */

import { describe, it, expect } from 'vitest';
import { FIXED_DT } from '@reefrunner/core';
import { GameLoop } from '../src/loop.js';
import { normalizeKey } from '../src/input.js';

describe('GameLoop', () => {
  it('steps exactly floor(frameTime / dt) times and renders once', () => {
    let steps = 0;
    let renders = 0;
    const loop = new GameLoop(
      () => {
        steps++;
      },
      () => {
        renders++;
      },
      { dt: FIXED_DT, maxFrameTime: 1.0 },
    );
    const n = loop.advance(1.0);
    expect(n).toBe(60);
    expect(steps).toBe(60);
    expect(renders).toBe(1);
    expect(loop.stepCount).toBe(60);
  });

  it('passes the leftover fraction as interpolation alpha in [0, 1)', () => {
    const alphas: number[] = [];
    const loop = new GameLoop(() => {}, (a) => { alphas.push(a); }, { dt: FIXED_DT, maxFrameTime: 1 });
    loop.advance(0.5 + FIXED_DT / 2); // 30 steps, half a step left over
    expect(alphas).toHaveLength(1);
    expect(alphas[0]).toBeCloseTo(0.5, 9);
    loop.advance(FIXED_DT / 2); // completes the half step: lands on a boundary, alpha ~ 0
    expect(alphas).toHaveLength(2);
    expect(alphas[1] ?? -1).toBeCloseTo(0, 9);
  });

  it('accumulates sub-step time across frames', () => {
    let steps = 0;
    const loop = new GameLoop(() => { steps++; }, () => {}, { dt: FIXED_DT });
    loop.advance(0.005); // no step yet
    expect(steps).toBe(0);
    loop.advance(0.005); // still no step (0.01 < 1/60)
    expect(steps).toBe(0);
    loop.advance(0.005); // still no step (0.015 < 1/60)
    expect(steps).toBe(0);
    loop.advance(0.005); // 0.02 > 1/60: one step fires
    expect(steps).toBe(1);
  });

  it('clamps runaway frames (spiral-of-death guard)', () => {
    let steps = 0;
    const loop = new GameLoop(() => { steps++; }, () => {}, { dt: FIXED_DT, maxFrameTime: 0.25 });
    const n = loop.advance(10); // a 10-second stall
    expect(n).toBe(15); // 0.25s / (1/60)
    expect(steps).toBe(15);
  });

  it('rejects invalid dt and frame times loudly', () => {
    expect(() => new GameLoop(() => {}, () => {}, { dt: 0 })).toThrow();
    expect(() => new GameLoop(() => {}, () => {}, { dt: -1 })).toThrow();
    expect(() => new GameLoop(() => {}, () => {}, { dt: Number.NaN })).toThrow();
    const loop = new GameLoop(() => {}, () => {});
    expect(() => loop.advance(-1)).toThrow();
    expect(() => loop.advance(Number.NaN)).toThrow();
  });

  it('start/stop drive an injected frame scheduler', () => {
    let pending: ((nowMs: number) => void) | null = null;
    let nowMs = 0;
    let steps = 0;
    const loop = new GameLoop(
      () => { steps++; },
      () => {},
      {
        dt: FIXED_DT,
        requestFrame: (cb) => {
          pending = cb;
          return 1;
        },
        cancelFrame: () => {
          pending = null;
        },
        now: () => nowMs,
      },
    );
    expect(loop.isRunning).toBe(false);
    loop.start();
    expect(loop.isRunning).toBe(true);
    expect(pending).not.toBeNull();
    // Three frames of 100ms each: 6 steps per frame.
    for (let i = 0; i < 3; i++) {
      nowMs += 100;
      const cb = pending;
      expect(cb).not.toBeNull();
      cb?.(nowMs);
    }
    expect(steps).toBe(18);
    loop.stop();
    expect(loop.isRunning).toBe(false);
    expect(pending).toBeNull();
    // Stopping is idempotent and starting again works.
    loop.stop();
    loop.start();
    expect(loop.isRunning).toBe(true);
    loop.stop();
  });
});

describe('input key normalization', () => {
  it('maps swim verbs', () => {
    expect(normalizeKey('ArrowUp', 'ArrowUp')).toBe('up');
    expect(normalizeKey('w', 'KeyW')).toBe('up');
    expect(normalizeKey('W', 'KeyW')).toBe('up');
    expect(normalizeKey('ArrowDown', 'ArrowDown')).toBe('down');
    expect(normalizeKey('s', 'KeyS')).toBe('down');
    expect(normalizeKey('S', 'KeyS')).toBe('down');
  });

  it('maps edge-triggered verbs', () => {
    expect(normalizeKey(' ', 'Space')).toBe('jump');
    expect(normalizeKey('Shift', 'ShiftLeft')).toBe('dash');
    expect(normalizeKey('Shift', 'ShiftRight')).toBe('dash');
  });

  it('falls back to physical codes for non-US layouts', () => {
    expect(normalizeKey('ö', 'KeyW')).toBe('up');
    expect(normalizeKey('ä', 'KeyS')).toBe('down');
  });

  it('maps readability-aid keys', () => {
    expect(normalizeKey('f', 'KeyF')).toBe('overlay');
    expect(normalizeKey('F', 'KeyF')).toBe('overlay');
    expect(normalizeKey('v', 'KeyV')).toBe('telegraph');
    expect(normalizeKey('V', 'KeyV')).toBe('telegraph');
  });

  it('returns null for unbound keys', () => {
    expect(normalizeKey('x', 'KeyX')).toBeNull();
    expect(normalizeKey('Enter', 'Enter')).toBeNull();
  });
});