/**
 * Keyboard/pointer input mapped to the core `RunnerInput` struct.
 *
 * The DOM layer never touches simulation state: it only maintains a set of
 * held keys/pointers and a queue of edge-triggered presses (jump/dash), and
 * the fixed-timestep loop drains that queue once per step. This keeps input
 * deterministic — the same key sequence always produces the same input
 * sequence, which is what makes replays byte-stable.
 *
 * Bindings:
 *  - held: ArrowUp / W = swim up, ArrowDown / S = swim down;
 *  - edge: Space / ArrowUp / W / pointer press = jump, Shift / pointer
 *    double-tap-or-second-press = dash;
 *  - readability aids (never touch the simulation):
 *      F = toggle the flow-arrow overlay,
 *      Shift (hold) = slow-mo current reading,
 *      V = toggle the pre-reroute telegraph;
 *  - pointer: pressing the canvas jumps (and dashes on a second press while
 *    one is already held), so touch/mouse players get the same verbs.
 */

import type { RunnerInput } from '@reefrunner/core';

/** A DOM event surface the mapper attaches to (window + canvas). */
export interface InputTargets {
  window: Window;
  canvas: HTMLCanvasElement;
}

/** A readability aid the shell can toggle from input events. */
export interface ReadabilityAids {
  /** Toggle the full flow-arrow overlay. */
  toggleFlowOverlay(): void;
  /** Set slow-mo (hold Shift) on/off. */
  setSlowMo(active: boolean): void;
  /** Toggle the pre-reroute telegraph pulse. */
  toggleTelegraph(): void;
}

/**
 * Maps keyboard/pointer events to core input structs.
 *
 * `sample()` returns the input for the NEXT fixed step and consumes any
 * queued edge presses; held keys are reported every step while held.
 */
export class InputMapper {
  private readonly held = new Set<string>();
  /** Queued edge-triggered presses (jump/dash), drained one per step. */
  private readonly edgeQueue: ('jump' | 'dash')[] = [];
  private pointerDown = false;
  private readonly detachFns: (() => void)[] = [];
  private disposed = false;

  private readonly targets: InputTargets;
  /** Optional readability-aid hooks (overlay / slow-mo / telegraph). */
  private readonly aids: ReadabilityAids | null;

  constructor(targets: InputTargets, aids?: ReadabilityAids) {
    this.targets = targets;
    this.aids = aids ?? null;
    const { window, canvas } = this.targets;

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.repeat) return;
      const key = normalizeKey(e.key, e.code);
      if (key === null) return;
      this.held.add(key);
      if (key === 'up' || key === 'jump') this.edgeQueue.push('jump');
      if (key === 'dash') this.edgeQueue.push('dash');
      if (key === 'dash' && this.aids) this.aids.setSlowMo(true);
      if (key === 'overlay' && this.aids) this.aids.toggleFlowOverlay();
      if (key === 'telegraph' && this.aids) this.aids.toggleTelegraph();
      // Stop the page scrolling under arrow/space input.
      e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      const key = normalizeKey(e.key, e.code);
      if (key !== null) this.held.delete(key);
      if (key === 'dash' && this.aids) this.aids.setSlowMo(false);
    };
    const onPointerDown = (): void => {
      if (this.pointerDown) {
        this.edgeQueue.push('dash');
      } else {
        this.edgeQueue.push('jump');
      }
      this.pointerDown = true;
    };
    const onPointerUp = (): void => {
      this.pointerDown = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);

    this.detachFns.push(() => {
      window.removeEventListener('keydown', onKeyDown);
    });
    this.detachFns.push(() => {
      window.removeEventListener('keyup', onKeyUp);
    });
    this.detachFns.push(() => {
      canvas.removeEventListener('pointerdown', onPointerDown);
    });
    this.detachFns.push(() => {
      window.removeEventListener('pointerup', onPointerUp);
    });
  }

  /**
   * The core input struct for the next fixed step. Held verbs are reported
   * while held; edge verbs are consumed from the queue (at most one of each
   * per step, so a burst of presses cannot teleport the runner).
   */
  sample(): RunnerInput {
    const input: RunnerInput = {};
    if (this.held.has('up')) input.up = true;
    if (this.held.has('down')) input.down = true;
    const jump = this.edgeQueue.indexOf('jump');
    if (jump !== -1) {
      input.jump = true;
      this.edgeQueue.splice(jump, 1);
    }
    const dash = this.edgeQueue.indexOf('dash');
    if (dash !== -1) {
      input.dash = true;
      this.edgeQueue.splice(dash, 1);
    }
    return input;
  }

  /** True while any key or pointer is held (used for the HUD hint). */
  get anyHeld(): boolean {
    return this.held.size > 0 || this.pointerDown;
  }

  /** Drop all state and detach every listener. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const detach of this.detachFns) detach();
    this.detachFns.length = 0;
    this.held.clear();
    this.edgeQueue.length = 0;
    this.pointerDown = false;
  }
}

/**
 * Normalize a DOM key event to one of the mapper's verbs. Returns null for
 * keys the game does not bind.
 */
export function normalizeKey(
  key: string,
  code: string,
): 'up' | 'down' | 'jump' | 'dash' | 'overlay' | 'telegraph' | null {
  switch (key) {
    case 'ArrowUp':
    case 'w':
    case 'W':
      return 'up';
    case 'ArrowDown':
    case 's':
    case 'S':
      return 'down';
    case ' ':
      return 'jump';
    case 'Shift':
      return 'dash';
    case 'f':
    case 'F':
      return 'overlay';
    case 'v':
    case 'V':
      return 'telegraph';
    default:
      break;
  }
  // Fall back to physical codes so non-US layouts still work.
  if (code === 'KeyW') return 'up';
  if (code === 'KeyS') return 'down';
  if (code === 'Space') return 'jump';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'dash';
  if (code === 'KeyF') return 'overlay';
  if (code === 'KeyV') return 'telegraph';
  return null;
}