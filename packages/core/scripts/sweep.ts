/**
 * CLI: grid-search the balance knobs (flowStrength x siltRate x doorSpacing)
 * and write the metrics to a CSV file.
 *
 * Usage (from the repo root):
 *   npm run sweep -- --out metrics.csv
 *   npm run sweep -- --flow 0.8,1.2 --silt 0.02,0.04 --doors 400,600 --seconds 30
 *   npm run sweep -- --seeds 7,reef --out /tmp/sweep.csv
 *
 * Each axis is a comma-separated list of values; the grid is their cartesian
 * product (row-major: flow x silt x doors). Defaults give a 2x2x2 grid.
 * Writes `metrics.csv` by default; exits non-zero if any run violated an
 * invariant, so CI can gate on it.
 */

import { writeFileSync } from 'node:fs';
import { runSweep, formatSweepCSV } from '../src/sweep.ts';
import type { SweepPoint } from '../src/sweep.ts';

interface Args {
  flow: number[];
  silt: number[];
  doors: number[];
  seeds: string[];
  seconds: number;
  out: string;
}

function parseNumberList(raw: string, name: string): number[] {
  const values = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map((s) => {
      const n = Number(s);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`--${name} values must be positive numbers, got ${s}`);
      }
      return n;
    });
  if (values.length === 0) {
    throw new Error(`--${name} requires at least one value`);
  }
  return values;
}

function parseArgs(argv: string[]): Args {
  let flow = [0.8, 1.2];
  let silt = [0.02, 0.04];
  let doors = [400, 600];
  let seeds = ['7'];
  let seconds = 30;
  let out = 'metrics.csv';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--flow') {
      flow = parseNumberList(argv[++i] ?? '', 'flow');
    } else if (arg === '--silt') {
      silt = parseNumberList(argv[++i] ?? '', 'silt');
    } else if (arg === '--doors') {
      doors = parseNumberList(argv[++i] ?? '', 'doors');
    } else if (arg === '--seeds') {
      seeds = (argv[++i] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
      if (seeds.length === 0) throw new Error('--seeds requires at least one seed');
    } else if (arg === '--seconds') {
      const raw = argv[++i] ?? '';
      seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`--seconds must be a positive number, got ${raw}`);
      }
    } else if (arg === '--out') {
      out = argv[++i] ?? '';
      if (out === '') throw new Error('--out requires a value');
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }
  return { flow, silt, doors, seeds, seconds, out };
}

/** Build the row-major cartesian grid from the three axes. */
export function buildGrid(flow: number[], silt: number[], doors: number[]): SweepPoint[] {
  const grid: SweepPoint[] = [];
  for (const f of flow) {
    for (const s of silt) {
      for (const d of doors) {
        grid.push({ flowStrength: f, siltRate: s, doorSpacing: d });
      }
    }
  }
  return grid;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const grid = buildGrid(args.flow, args.silt, args.doors);
  const result = runSweep(grid, { seeds: args.seeds, seconds: args.seconds });
  const csv = formatSweepCSV(result);
  writeFileSync(args.out, csv, 'utf8');

  const violations = result.rows.reduce((sum, r) => sum + r.violations, 0);
  process.stdout.write(
    `sweep: ${String(grid.length)} grid points x ${String(args.seeds.length)} seeds ` +
      `= ${String(result.rows.length)} runs (${String(args.seconds)}s each)\n`,
  );
  process.stdout.write(`wrote ${args.out} (${String(csv.length)} bytes)\n`);
  process.stdout.write(
    `invariants: ${violations === 0 ? 'OK' : `${String(violations)} VIOLATIONS`}\n`,
  );
  if (violations > 0) {
    process.exitCode = 1;
  }
}

main();