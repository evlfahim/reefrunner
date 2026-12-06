/**
 * @reefrunner/core — pure, DOM-free deterministic core.
 *
 * No window, no document, no canvas: everything here must be runnable in
 * Node, in a browser, or driven by a bot. Later steps fill this in with the
 * seeded RNG, flow field, silt/door mechanics and the ReefWorld class.
 */

export * from './math.js';
export * from './flow.js';
export * from './silt.js';
export * from './corridor.js';
export * from './runner.js';
export * from './replay.js';
export * from './level.js';
export * from './sim.js';
export * from './sweep.js';

export const CORE_VERSION = '0.1.0';

/** Fixed simulation timestep (seconds) used by every world step. */
export const FIXED_DT = 1 / 60;

/** Placeholder marker so the package surface is non-empty until step 2. */
export function coreInfo(): { name: string; version: string; fixedDt: number } {
  return { name: '@reefrunner/core', version: CORE_VERSION, fixedDt: FIXED_DT };
}