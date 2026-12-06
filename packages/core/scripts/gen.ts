/**
 * CLI: generate a level JSON for a seed.
 *
 * Usage (from the repo root):
 *   npm run gen -- --seed 7
 *   npm run gen -- --seed 7 --out levels/level-7.json
 *   npm run gen -- --seed 7 --stdout
 *
 * The output is deterministic: the same seed always produces the same bytes,
 * so the golden-file test can diff generator changes.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { generateLevelJSON, levelToJSON } from '../src/level.ts';

interface Args {
  seed: string;
  out: string;
  stdout: boolean;
}

function parseArgs(argv: string[]): Args {
  let seed = '7';
  let out = '';
  let stdout = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--seed') {
      seed = argv[++i] ?? '';
      if (seed === '') throw new Error('--seed requires a value');
    } else if (arg === '--out') {
      out = argv[++i] ?? '';
      if (out === '') throw new Error('--out requires a value');
    } else if (arg === '--stdout') {
      stdout = true;
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }
  if (!stdout && out === '') {
    out = resolve(process.cwd(), 'levels', `level-${seed}.json`);
  }
  return { seed, out, stdout };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const level = generateLevelJSON(args.seed);
  const json = levelToJSON(level);
  if (args.stdout) {
    process.stdout.write(`${json}\n`);
  } else {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, `${json}\n`, 'utf8');
    process.stdout.write(
      `wrote ${args.out} (seed ${args.seed}, ${String(level.doors.length)} doors, ${String(level.coral.length)} coral)\n`,
    );
  }
}

main();