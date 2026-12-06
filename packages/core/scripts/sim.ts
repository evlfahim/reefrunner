/**
 * CLI: run a headless simulation of a seeded reef and print the metrics.
 *
 * Usage (from the repo root):
 *   npm run sim -- --seed 7 --seconds 60
 *   npm run sim -- --seed reef --seconds 30
 *
 * Prints doors found, reroutes, deaths, Surge uptime, distance, and the
 * invariant verdict (no NaN, no stuck-in-wall, bounded flow). Exits non-zero
 * when any invariant was violated, so CI can gate on it.
 */

import { runSim, formatSimReport } from '../src/sim.ts';

interface Args {
  seed: string;
  seconds: number;
}

function parseArgs(argv: string[]): Args {
  let seed = '7';
  let seconds = 60;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--seed') {
      seed = argv[++i] ?? '';
      if (seed === '') throw new Error('--seed requires a value');
    } else if (arg === '--seconds') {
      const raw = argv[++i] ?? '';
      if (raw === '') throw new Error('--seconds requires a value');
      seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`--seconds must be a positive number, got ${raw}`);
      }
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }
  return { seed, seconds };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const metrics = runSim(args.seed, { seconds: args.seconds });
  process.stdout.write(`${formatSimReport(metrics)}\n`);
  if (metrics.violations.length > 0) {
    process.exitCode = 1;
  }
}

main();