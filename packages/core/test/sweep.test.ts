import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  runSweep,
  formatSweepCSV,
  buildSweepLevel,
  pruneDoorsToSpacing,
  generateLevelJSON,
} from '../src/index.js';
import type { SweepPoint, SweepResult } from '../src/index.js';

/**
 * Step 11: the balance sweep CLI.
 *
 * The headline test runs a 2x2 grid (flowStrength x siltRate x doorSpacing)
 * end to end through the library and through the CLI, proving the sweep
 * runs, writes a well-formed metrics.csv and stays deterministic.
 */

const GRID_2X2: SweepPoint[] = [
  { flowStrength: 0.8, siltRate: 0.02, doorSpacing: 400 },
  { flowStrength: 0.8, siltRate: 0.04, doorSpacing: 400 },
  { flowStrength: 1.2, siltRate: 0.02, doorSpacing: 600 },
  { flowStrength: 1.2, siltRate: 0.04, doorSpacing: 600 },
];

describe('buildSweepLevel', () => {
  it('bakes the grid point into the level config', () => {
    const point: SweepPoint = { flowStrength: 1.5, siltRate: 0.05, doorSpacing: 500 };
    const level = buildSweepLevel(point, '7');
    expect(level.flow.flowStrength).toBe(1.5);
    expect(level.silt.scourRate).toBe(0.05);
    expect(level.curve).toHaveLength(1);
    expect(level.curve[0]?.flowStrength).toBe(1.5);
    expect(level.curve[0]?.scourRate).toBe(0.05);
    expect(level.curve[0]?.doorSpacing).toBe(500);
  });

  it('is deterministic: same point + seed -> identical level', () => {
    const point: SweepPoint = { flowStrength: 1.1, siltRate: 0.03, doorSpacing: 450 };
    expect(buildSweepLevel(point, 'reef')).toEqual(buildSweepLevel(point, 'reef'));
  });

  it('rejects nonsense grid points loudly', () => {
    expect(() => buildSweepLevel({ flowStrength: 0, siltRate: 0.02, doorSpacing: 400 }, '7'))
      .toThrow(/flowStrength/);
    expect(() => buildSweepLevel({ flowStrength: 1, siltRate: -1, doorSpacing: 400 }, '7'))
      .toThrow(/siltRate/);
    expect(() => buildSweepLevel({ flowStrength: 1, siltRate: 0.02, doorSpacing: 0 }, '7'))
      .toThrow(/doorSpacing/);
  });
});

describe('pruneDoorsToSpacing', () => {
  it('keeps at least doorSpacing between hidden doors in a layer', () => {
    const point: SweepPoint = { flowStrength: 1, siltRate: 0.02, doorSpacing: 500 };
    const level = buildSweepLevel(point, '7');
    const pruned = pruneDoorsToSpacing(level, 500);
    const byLayer = new Map<number, number[]>();
    for (const d of pruned.doors) {
      if (d.alwaysOpen) continue;
      const xs = byLayer.get(d.layer) ?? [];
      xs.push(d.x);
      byLayer.set(d.layer, xs);
    }
    for (const xs of byLayer.values()) {
      const sorted = [...xs].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) {
        expect((sorted[i] ?? 0) - (sorted[i - 1] ?? 0)).toBeGreaterThanOrEqual(500 - 1e-9);
      }
    }
  });

  it('never prunes the permanent main channel', () => {
    const level = generateLevelJSON('7');
    const pruned = pruneDoorsToSpacing(level, 10_000);
    expect(pruned.doors.filter((d) => d.alwaysOpen)).toEqual(
      level.doors.filter((d) => d.alwaysOpen),
    );
  });

  it('does not mutate the input level', () => {
    const level = generateLevelJSON('7');
    const before = level.doors.length;
    pruneDoorsToSpacing(level, 10_000);
    expect(level.doors.length).toBe(before);
  });
});

describe('runSweep on a 2x2 grid', () => {
  it('produces one row per grid point x seed, in deterministic order', () => {
    const result = runSweep(GRID_2X2, { seconds: 10, seeds: ['7'] });
    expect(result.rows).toHaveLength(4);
    expect(result.rows.map((r) => r.pointIndex)).toEqual([0, 1, 2, 3]);
    for (const row of result.rows) {
      expect(row.seed).toBe('7');
      expect(row.seconds).toBe(10);
      expect(row.deaths === 0 || row.deaths === 1).toBe(true);
      expect(row.surgeUptime).toBeGreaterThanOrEqual(0);
      expect(row.surgeUptime).toBeLessThanOrEqual(1);
      expect(Number.isFinite(row.distance)).toBe(true);
    }
  });

  it('runs every seed on every grid point', () => {
    const result = runSweep(GRID_2X2.slice(0, 2), { seconds: 5, seeds: ['7', 'reef'] });
    expect(result.rows).toHaveLength(4);
    expect(result.rows.map((r) => r.seed)).toEqual(['7', 'reef', '7', 'reef']);
  });

  it('is deterministic: same grid -> identical rows', () => {
    const a = runSweep(GRID_2X2, { seconds: 10 });
    const b = runSweep(GRID_2X2, { seconds: 10 });
    expect(b.rows).toEqual(a.rows);
  });

  it('rejects empty grids, empty seeds and bad seconds loudly', () => {
    expect(() => runSweep([], { seconds: 5 })).toThrow(/at least one point/);
    expect(() => runSweep(GRID_2X2, { seconds: 5, seeds: [] })).toThrow(/at least one seed/);
    expect(() => runSweep(GRID_2X2, { seconds: 0 })).toThrow(/seconds/);
  });
});

describe('formatSweepCSV', () => {
  it('writes a header plus one line per row, ending with a newline', () => {
    const result = runSweep(GRID_2X2, { seconds: 5 });
    const csv = formatSweepCSV(result);
    const lines = csv.split('\n');
    expect(lines[lines.length - 1]).toBe('');
    expect(lines).toHaveLength(result.rows.length + 2);
    expect(lines[0]).toBe(
      'pointIndex,seed,flowStrength,siltRate,doorSpacing,seconds,doorsFound,' +
        'reroutes,deaths,surgeUptime,distance,hits,maxFlowSpeed,violations',
    );
    // First data row matches the first grid point.
    const first = lines[1]?.split(',') ?? [];
    expect(first[0]).toBe('0');
    expect(first[2]).toBe('0.8');
    expect(first[3]).toBe('0.02');
    expect(first[4]).toBe('400');
  });

  it('quotes cells that contain commas or quotes', () => {
    const result: SweepResult = {
      grid: [{ flowStrength: 1, siltRate: 0.02, doorSpacing: 400 }],
      seeds: ['a,b'],
      seconds: 5,
      rows: [
        {
          pointIndex: 0,
          seed: 'a,b',
          flowStrength: 1,
          siltRate: 0.02,
          doorSpacing: 400,
          seconds: 5,
          doorsFound: 0,
          reroutes: 0,
          deaths: 0,
          surgeUptime: 0,
          distance: 0,
          hits: 0,
          maxFlowSpeed: 0,
          violations: 0,
        },
      ],
    };
    expect(formatSweepCSV(result)).toContain('"a,b"');
  });
});

describe('sweep CLI end to end', () => {
  it('writes a well-formed metrics.csv for a 2x2 grid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reef-sweep-'));
    const out = join(dir, 'metrics.csv');
    try {
      const script = fileURLToPath(new URL('../scripts/sweep.ts', import.meta.url));
      const register = fileURLToPath(new URL('../scripts/register.ts', import.meta.url));
      const stdout = execFileSync(
        process.execPath,
        [
          '--experimental-strip-types',
          '--import',
          register,
          script,
          '--flow',
          '0.8,1.2',
          '--silt',
          '0.02,0.04',
          '--doors',
          '400,600',
          '--seconds',
          '5',
          '--out',
          out,
        ],
        { encoding: 'utf8', timeout: 120_000 },
      );
      expect(stdout).toContain('8 runs');
      expect(stdout).toContain('invariants: OK');

      const csv = readFileSync(out, 'utf8');
      const lines = csv.trimEnd().split('\n');
      // 2x2x2 grid = 8 points, one seed -> 8 rows + header.
      expect(lines).toHaveLength(9);
      expect(lines[0]).toContain('pointIndex,seed,flowStrength');
      for (const line of lines.slice(1)) {
        expect(line.split(',')).toHaveLength(14);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});