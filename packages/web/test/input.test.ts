/**
 * Tests for the InputMapper: DOM events -> core `RunnerInput` structs.
 *
 * Uses minimal stub window/canvas surfaces (addEventListener/removeEventListener
 * registries), so no browser is needed.
 */

import { describe, it, expect } from 'vitest';
import { InputMapper } from '../src/input.js';
import type { RunnerInput } from '@reefrunner/core';

type Listener = (event: never) => void;

/** A stub event-target surface with a listener registry. */
class StubTarget {
  readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  fire(type: string, event: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event as never);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeMapper(): { mapper: InputMapper; win: StubTarget; canvas: StubTarget } {
  const win = new StubTarget();
  const canvas = new StubTarget();
  const mapper = new InputMapper({ window: win as unknown as Window, canvas: canvas as unknown as HTMLCanvasElement });
  return { mapper, win, canvas };
}

function keyEvent(key: string, code: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { key, code, repeat: false, preventDefault: () => {}, ...extra };
}

describe('InputMapper', () => {
  it('reports held verbs every step', () => {
    const { mapper, win } = makeMapper();
    win.fire('keydown', keyEvent('ArrowUp', 'ArrowUp'));
    const a: RunnerInput = mapper.sample();
    expect(a.up).toBe(true);
    expect(a.down).toBeUndefined();
    // Held verbs persist across steps.
    const b: RunnerInput = mapper.sample();
    expect(b.up).toBe(true);
    win.fire('keyup', keyEvent('ArrowUp', 'ArrowUp'));
    expect(mapper.sample().up).toBeUndefined();
    mapper.dispose();
  });

  it('queues edge-triggered jumps and consumes one per step', () => {
    const { mapper, win } = makeMapper();
    win.fire('keydown', keyEvent(' ', 'Space'));
    win.fire('keydown', keyEvent(' ', 'Space'));
    const first = mapper.sample();
    expect(first.jump).toBe(true);
    // The second press is still queued and fires on the next step.
    const second = mapper.sample();
    expect(second.jump).toBe(true);
    // Queue drained.
    expect(mapper.sample().jump).toBeUndefined();
    mapper.dispose();
  });

  it('maps Shift to dash and W/S to swim', () => {
    const { mapper, win } = makeMapper();
    win.fire('keydown', keyEvent('Shift', 'ShiftLeft'));
    expect(mapper.sample().dash).toBe(true);
    win.fire('keydown', keyEvent('s', 'KeyS'));
    expect(mapper.sample().down).toBe(true);
    mapper.dispose();
  });

  it('ignores key repeats and unbound keys', () => {
    const { mapper, win } = makeMapper();
    win.fire('keydown', keyEvent(' ', 'Space', { repeat: true }));
    expect(mapper.sample().jump).toBeUndefined();
    win.fire('keydown', keyEvent('x', 'KeyX'));
    expect(mapper.sample()).toEqual({});
    mapper.dispose();
  });

  it('pointer press jumps; a second press while held dashes', () => {
    const { mapper, canvas } = makeMapper();
    canvas.fire('pointerdown');
    expect(mapper.sample().jump).toBe(true);
    canvas.fire('pointerdown'); // second press while pointer held
    expect(mapper.sample().dash).toBe(true);
    mapper.dispose();
  });

  it('anyHeld reflects held keys and pointer state', () => {
    const { mapper, win, canvas } = makeMapper();
    expect(mapper.anyHeld).toBe(false);
    win.fire('keydown', keyEvent('ArrowDown', 'ArrowDown'));
    expect(mapper.anyHeld).toBe(true);
    win.fire('keyup', keyEvent('ArrowDown', 'ArrowDown'));
    expect(mapper.anyHeld).toBe(false);
    canvas.fire('pointerdown');
    expect(mapper.anyHeld).toBe(true);
    mapper.dispose();
  });

  it('dispose detaches every listener and is idempotent', () => {
    const { mapper, win, canvas } = makeMapper();
    expect(win.listenerCount('keydown')).toBe(1);
    expect(win.listenerCount('keyup')).toBe(1);
    expect(win.listenerCount('pointerup')).toBe(1);
    expect(canvas.listenerCount('pointerdown')).toBe(1);
    mapper.dispose();
    expect(win.listenerCount('keydown')).toBe(0);
    expect(win.listenerCount('keyup')).toBe(0);
    expect(win.listenerCount('pointerup')).toBe(0);
    expect(canvas.listenerCount('pointerdown')).toBe(0);
    mapper.dispose(); // idempotent
    expect(mapper.anyHeld).toBe(false);
  });

  it('events after dispose are ignored', () => {
    const { mapper, win } = makeMapper();
    mapper.dispose();
    win.fire('keydown', keyEvent(' ', 'Space'));
    expect(mapper.sample()).toEqual({});
  });
});