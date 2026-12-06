/**
 * Golden-file tests for the level generator: the exported JSON for fixed
 * seeds is committed under `test/golden/`, and any generator change that
 * alters the output shows up as a diff here.
 *
 * Regenerate after an intentional generator change with:
 *   npm run gen -- --seed 7 --out test/golden/level-7.json
 *   npm run gen -- --seed reef --out test/golden/level-reef.json
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CURVE,
  generateLevelJSON,
  levelSubSeed,
  levelToJSON,
  parseLevelJSON,
  sampleDifficulty,
} from '../src/level.js';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'golden');

describe('level generator golden files', () => {
  it('seed 7 matches the committed golden file byte-for-byte', () => {
    const golden = readFileSync(join(GOLDEN_DIR, 'level-7.json'), 'utf8');
    const generated = `${levelToJSON(generateLevelJSON('7'))}\n`;
    expect(generated).toBe(golden);
  });

  it('string seed "reef" matches the committed golden file byte-for-byte', () => {
    const golden = readFileSync(join(GOLDEN_DIR, 'level-reef.json'), 'utf8');
    const generated = `${levelToJSON(generateLevelJSON('reef'))}\n`;
    expect(generated).toBe(golden);
  });

  it('numeric seed 7 and string seed "7" produce identical levels', () => {
    expect(levelToJSON(generateLevelJSON(7))).toBe(levelToJSON(generateLevelJSON('7')));
  });

  it('different seeds produce different levels', () => {
    const a = levelToJSON(generateLevelJSON('7'));
    const b = levelToJSON(generateLevelJSON('8'));
    expect(a).not.toBe(b);
  });
});

describe('level generator structure', () => {
  it('emits a valid, parseable level with a reachable main channel', () => {
    const level = generateLevelJSON('7');
    const parsed = parseLevelJSON(levelToJSON(level));
    expect(parsed).toEqual(level);
    expect(parsed.version).toBe(1);
    expect(parsed.nodes.some((n) => n.kind === 'entry')).toBe(true);
    expect(parsed.nodes.some((n) => n.kind === 'exit')).toBe(true);
    // The main channel is a chain of permanent doors: it visits one node per
    // layer, so every node ON the channel has exactly one permanent in-door.
    // Off-channel junctions are reachable only via hidden branches (which is
    // the point of the mechanic), so they are not required to have one.
    const main = parsed.doors.filter((d) => d.alwaysOpen);
    const inDoors = new Map<string, number>();
    for (const d of main) inDoors.set(d.to, (inDoors.get(d.to) ?? 0) + 1);
    // Walk the channel from the entry: it must reach the exit.
    const byFrom = new Map<string, string>();
    for (const d of main) byFrom.set(d.from, d.to);
    let cursor = 'entry';
    const visited = new Set<string>([cursor]);
    while (cursor !== 'exit') {
      const next = byFrom.get(cursor);
      if (!next || visited.has(next)) break;
      visited.add(next);
      cursor = next;
    }
    expect(cursor).toBe('exit');
    for (const id of visited) {
      if (id === 'entry') continue;
      expect(inDoors.get(id) ?? 0).toBe(1);
    }
    expect(main.length).toBe(visited.size - 1);
    // Every door references known nodes.
    const ids = new Set(parsed.nodes.map((n) => n.id));
    for (const d of parsed.doors) {
      expect(ids.has(d.from)).toBe(true);
      expect(ids.has(d.to)).toBe(true);
    }
    // Coral pillars are finite and inside the level length.
    for (const c of parsed.coral) {
      expect(Number.isFinite(c.x) && Number.isFinite(c.y)).toBe(true);
      expect(c.x + c.w).toBeLessThanOrEqual(parsed.length + 1e-9);
    }
  });

  it('rejects invalid curve configs loudly', () => {
    expect(() => generateLevelJSON('7', { curve: [] })).toThrow(/at least one knot/);
    expect(() =>
      generateLevelJSON('7', {
        curve: [{ distance: 0, flowStrength: 0, scourRate: 0.02, coralSpacing: 200, doorSpacing: 400 }],
      }),
    ).toThrow(/flowStrength/);
    expect(() => generateLevelJSON('7', { layers: 0 })).toThrow(/layers/);
  });
});

describe('difficulty curve', () => {
  it('is piecewise-linear and clamped at both ends', () => {
    expect(sampleDifficulty(DEFAULT_CURVE, -100)).toEqual(DEFAULT_CURVE[0]);
    expect(sampleDifficulty(DEFAULT_CURVE, 99999)).toEqual(DEFAULT_CURVE[DEFAULT_CURVE.length - 1]);
    const mid = sampleDifficulty(DEFAULT_CURVE, 1250);
    expect(mid.flowStrength).toBeCloseTo(0.85, 10);
    expect(mid.scourRate).toBeCloseTo(0.025, 10);
    expect(mid.coralSpacing).toBeCloseTo(225, 10);
    expect(mid.doorSpacing).toBeCloseTo(560, 10);
  });

  it('ramps difficulty monotonically with distance', () => {
    let prevFlow = -Infinity;
    let prevScour = Infinity;
    for (let d = 0; d <= 12000; d += 250) {
      const k = sampleDifficulty(DEFAULT_CURVE, d);
      expect(k.flowStrength).toBeGreaterThanOrEqual(prevFlow);
      expect(k.scourRate).toBeLessThanOrEqual(prevScour);
      prevFlow = k.flowStrength;
      prevScour = k.scourRate;
    }
  });
});

describe('level helpers', () => {
  it('levelSubSeed is deterministic and label-dependent', () => {
    expect(levelSubSeed('7', 'coral')).toBe(levelSubSeed('7', 'coral'));
    expect(levelSubSeed('7', 'coral')).not.toBe(levelSubSeed('7', 'silt'));
    expect(levelSubSeed(7, 'coral')).toBe(levelSubSeed('7', 'coral'));
  });

  it('parseLevelJSON rejects malformed input loudly', () => {
    expect(() => parseLevelJSON('not json')).toThrow(/invalid JSON/);
    expect(() => parseLevelJSON('[]')).toThrow(/must be an object/);
    expect(() =>
      parseLevelJSON(
        JSON.stringify({ version: 2, nodes: [], doors: [], coral: [], curve: [] }),
      ),
    ).toThrow(/unsupported version/);
    expect(() =>
      parseLevelJSON(
        JSON.stringify({ version: 1, seed: 5, nodes: [], doors: [], coral: [], curve: [] }),
      ),
    ).toThrow(/seed/);
  });
});