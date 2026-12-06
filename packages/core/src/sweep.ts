/**
 * The balance sweep: grid-search the three headline balance knobs —
 * flowStrength x siltRate x doorSpacing — by running the headless sim
 * harness over every combination and emitting the metrics as CSV.
 *
 * Design (deterministic, DOM-free, replay-safe):
 *  - `runSweep` is a pure function of (seeds, grid, options): same inputs
 *    always produce the same rows, in the same order.
 *  - Each grid point overrides the level generator config:
 *      * flowStrength -> `flow.flowStrength` (the curl-noise multiplier),
 *      * siltRate     -> `silt.scourRate`   (silt scoured per flow speed),
 *      * doorSpacing  -> the difficulty curve is rebuilt as a single knot
 *        carrying the point's values, and the corridor is pruned so hidden
 *        branch doors sit roughly `doorSpacing` apart horizontally.
 *  - `formatSweepCSV` serialises the rows to a stable CSV string; the CLI
 *    (`npm run sweep`) writes it to `metrics.csv`.
 *
 * The sweep never throws on a bad run: invariant violations are recorded in
 * the row's `violations` column so a broken balance point is visible in the
 * CSV instead of killing the whole sweep.
 */

import { runSim } from './sim.js';
import type { SimMetrics, SimOptions } from './sim.js';
import { generateLevelJSON } from './level.js';
import type { LevelJSON, LevelGenConfig, DifficultyKnot } from './level.js';

/** One point of the balance grid. */
export interface SweepPoint {
  /** Curl-noise strength multiplier applied to the flow field. */
  flowStrength: number;
  /** Silt scoured per unit of flow speed per second. */
  siltRate: number;
  /** Target horizontal spacing between hidden branch doors (world units). */
  doorSpacing: number;
}

/** Options for a sweep. */
export interface SweepOptions {
  /** Seeds to run each grid point on. Default `['7']`. */
  seeds?: string[];
  /** Simulated seconds per run. Default 30. */
  seconds?: number;
  /** Sim options forwarded to `runSim` (policy, dt, ...). */
  sim?: Omit<SimOptions, 'level' | 'levelJSON' | 'seconds'>;
}

/** One CSV row: a grid point x seed combination with its sim metrics. */
export interface SweepRow {
  /** Grid point index (row-major over flowStrength, siltRate, doorSpacing). */
  pointIndex: number;
  /** Seed this row was run on. */
  seed: string;
  /** The grid point's values. */
  flowStrength: number;
  siltRate: number;
  doorSpacing: number;
  /** Simulated seconds. */
  seconds: number;
  /** Non-permanent doors that opened at least once. */
  doorsFound: number;
  /** Close events on non-permanent doors. */
  reroutes: number;
  /** 1 if the runner died, else 0. */
  deaths: number;
  /** Fraction of steps alive with Surge >= coral cost. */
  surgeUptime: number;
  /** Furthest x reached (world units). */
  distance: number;
  /** Coral hits survived. */
  hits: number;
  /** Fastest local flow speed observed. */
  maxFlowSpeed: number;
  /** Invariant violations found (encoded into the CSV `violations` column). */
  violations: number;
}

/** The result of a sweep: rows plus the grid it was run on. */
export interface SweepResult {
  /** The grid, flattened in row-major order. */
  grid: SweepPoint[];
  /** Seeds each point was run on. */
  seeds: string[];
  /** Simulated seconds per run. */
  seconds: number;
  /** One row per (grid point x seed), in deterministic order. */
  rows: SweepRow[];
}

/** Validate a grid point loudly. */
function validatePoint(p: SweepPoint): void {
  if (!Number.isFinite(p.flowStrength) || p.flowStrength <= 0) {
    throw new Error(`sweep: flowStrength must be > 0, got ${String(p.flowStrength)}`);
  }
  if (!Number.isFinite(p.siltRate) || p.siltRate <= 0) {
    throw new Error(`sweep: siltRate must be > 0, got ${String(p.siltRate)}`);
  }
  if (!Number.isFinite(p.doorSpacing) || p.doorSpacing <= 0) {
    throw new Error(`sweep: doorSpacing must be > 0, got ${String(p.doorSpacing)}`);
  }
}

/**
 * Build a level for a grid point: the generator config carries the point's
 * flowStrength and siltRate, and the difficulty curve collapses to a single
 * knot so the whole run sees exactly the point's values. The corridor is
 * then pruned so hidden branch doors sit roughly `doorSpacing` apart
 * horizontally (the main channel is never pruned, so the exit stays
 * reachable).
 */
export function buildSweepLevel(point: SweepPoint, seed: string | number): LevelJSON {
  validatePoint(point);
  const knot: DifficultyKnot = {
    distance: 0,
    flowStrength: point.flowStrength,
    scourRate: point.siltRate,
    coralSpacing: 180,
    doorSpacing: point.doorSpacing,
  };
  const config: LevelGenConfig = {
    curve: [knot],
    flow: { flowStrength: point.flowStrength },
    silt: { scourRate: point.siltRate },
  };
  const level = generateLevelJSON(seed, config);
  return pruneDoorsToSpacing(level, point.doorSpacing);
}

/**
 * Prune hidden branch doors so consecutive doors in the same layer are at
 * least `minSpacing` apart horizontally. Permanent (main channel) doors are
 * never removed, so the guaranteed exit path survives. Pure: returns a new
 * level, the input is untouched.
 */
export function pruneDoorsToSpacing(level: LevelJSON, minSpacing: number): LevelJSON {
  if (!Number.isFinite(minSpacing) || minSpacing <= 0) {
    throw new Error(`pruneDoorsToSpacing: minSpacing must be > 0, got ${String(minSpacing)}`);
  }
  // Keep the last kept door per layer; drop branch doors too close to it.
  const lastKeptX = new Map<number, number>();
  const kept = level.doors.filter((d) => {
    if (d.alwaysOpen) return true;
    const last = lastKeptX.get(d.layer);
    if (last !== undefined && Math.abs(d.x - last) < minSpacing) return false;
    lastKeptX.set(d.layer, d.x);
    return true;
  });
  return { ...level, doors: kept };
}

/**
 * Run the balance sweep: for every grid point x seed, run the headless sim
 * and collect a row. Deterministic: same inputs -> same rows, same order.
 */
export function runSweep(grid: SweepPoint[], options: SweepOptions = {}): SweepResult {
  if (grid.length === 0) {
    throw new Error('runSweep: grid must have at least one point');
  }
  for (const p of grid) validatePoint(p);
  const seeds = options.seeds ?? ['7'];
  if (seeds.length === 0) {
    throw new Error('runSweep: seeds must have at least one seed');
  }
  const seconds = options.seconds ?? 30;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`runSweep: seconds must be > 0, got ${String(seconds)}`);
  }

  const rows: SweepRow[] = [];
  for (let i = 0; i < grid.length; i++) {
    const point = grid[i] as SweepPoint;
    for (const seed of seeds) {
      const levelJSON = buildSweepLevel(point, seed);
      const m: SimMetrics = runSim(seed, {
        seconds,
        levelJSON,
        ...options.sim,
      });
      rows.push({
        pointIndex: i,
        seed,
        flowStrength: point.flowStrength,
        siltRate: point.siltRate,
        doorSpacing: point.doorSpacing,
        seconds,
        doorsFound: m.doorsFound,
        reroutes: m.reroutes,
        deaths: m.deaths,
        surgeUptime: m.surgeUptime,
        distance: m.distance,
        hits: m.hits,
        maxFlowSpeed: m.maxFlowSpeed,
        violations: m.violations.length,
      });
    }
  }
  return { grid: [...grid], seeds: [...seeds], seconds, rows };
}

/** CSV column order (stable; the CLI and tests both rely on it). */
const CSV_COLUMNS: (keyof SweepRow)[] = [
  'pointIndex',
  'seed',
  'flowStrength',
  'siltRate',
  'doorSpacing',
  'seconds',
  'doorsFound',
  'reroutes',
  'deaths',
  'surgeUptime',
  'distance',
  'hits',
  'maxFlowSpeed',
  'violations',
];

/** Escape a CSV cell (quote when it contains a comma, quote or newline). */
function csvCell(value: string | number): string {
  const s = String(value);
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Serialise a sweep result to CSV: a header line, then one line per row in
 * `SweepResult.rows` order. Pure, so tests can assert on the exact bytes.
 */
export function formatSweepCSV(result: SweepResult): string {
  const lines: string[] = [CSV_COLUMNS.join(',')];
  for (const row of result.rows) {
    lines.push(CSV_COLUMNS.map((col) => csvCell(row[col])).join(','));
  }
  return `${lines.join('\n')}\n`;
}