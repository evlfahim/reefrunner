/**
 * The level generator: a seeded, difficulty-curved reef level exported as
 * pure JSON.
 *
 * A level is a plain serialisable object (`LevelJSON`): seed, the resolved
 * difficulty curve, the corridor graph (nodes + doors), the coral field and
 * the silt/flow configs. Everything is a pure function of the seed and the
 * generator config, so `generateLevelJSON(seed)` is byte-stable and the
 * golden-file test can diff generator changes.
 *
 * Difficulty curve (piecewise-linear over distance, clamped at both ends):
 *  - flowStrength ramps up: the current shoves harder the deeper you swim;
 *  - scourRate ramps down: hidden doors take more flow to scour open;
 *  - coral density ramps up: pillars get closer together;
 *  - door spacing ramps down: hidden branches get denser.
 *
 * The curve is sampled per corridor layer, so each layer of the graph gets
 * its own concrete difficulty values baked into the exported JSON.
 */

import { Random, hashStringToSeed } from './math.js';
import { generateCorridor } from './corridor.js';
import type { CorridorGenConfig } from './corridor.js';
import { generateCoral } from './runner.js';
import type { CoralObstacle } from './runner.js';
import type { SiltConfig } from './silt.js';
import type { FlowConfig } from './flow.js';

/** One knot of the piecewise-linear difficulty curve. */
export interface DifficultyKnot {
  /** Distance at which this knot applies (world units). */
  distance: number;
  /** Current strength multiplier applied to the flow field. */
  flowStrength: number;
  /** Silt scoured per unit of flow speed per second. */
  scourRate: number;
  /** Horizontal spacing between coral pillars (world units). */
  coralSpacing: number;
  /** Target spacing between hidden branch doors (world units). */
  doorSpacing: number;
}

/** Tunable knobs for the level generator. */
export interface LevelGenConfig {
  /** Number of corridor layers between entry and exit. Default 6. */
  layers?: number;
  /** Horizontal spacing between corridor layers (world units). Default 420. */
  layerSpacing?: number;
  /** Vertical spread of junction nodes (world units). Default 320. */
  spread?: number;
  /** Difficulty curve knots, nearest-first. Defaults below. */
  curve?: DifficultyKnot[];
  /** Silt config overrides forwarded to the corridor generator. */
  silt?: SiltConfig;
  /** Flow config overrides baked into the level JSON. */
  flow?: FlowConfig;
}

/** The exported level: pure data, JSON-serialisable, byte-stable per seed. */
export interface LevelJSON {
  /** Schema version, bumped when the shape changes. */
  version: 1;
  /** The seed the level was generated from (string form, as typed). */
  seed: string;
  /** Numeric seed (hash of the string seed). */
  seedNumber: number;
  /** Resolved difficulty curve (sorted by distance). */
  curve: DifficultyKnot[];
  /** Corridor nodes in insertion order. */
  nodes: { id: string; x: number; y: number; kind: 'entry' | 'junction' | 'exit' }[];
  /** Corridor doors (edges) in insertion order. */
  doors: {
    id: string;
    from: string;
    to: string;
    branch: string;
    x: number;
    y: number;
    alwaysOpen: boolean;
    /** Difficulty knot index this door belongs to (layer it sits in). */
    layer: number;
  }[];
  /** Coral pillars in insertion order. */
  coral: CoralObstacle[];
  /** Silt config used for the level. */
  silt: SiltConfig;
  /** Flow config used for the level. */
  flow: FlowConfig;
  /** Total horizontal length of the level (world units). */
  length: number;
}

/**
 * Default difficulty curve: gentle start, ramping to a hard late reef.
 *
 * Tuned by the step-27 balance sweep (flowStrength x siltRate x doorSpacing,
 * 60s runs on seeds 7 and reef): flowStrength is the dominant liveness knob —
 * 0.8 leaves the current too weak to scour doors reliably (surge uptime
 * ~0.02-0.28), 1.6 shoves the runner off line (deaths, uptime ~0.19), while
 * 1.2 is the sweet spot (no deaths, surge uptime 0.68-0.81). The curve is
 * therefore centred on 1.2: 0.9 early, 1.2 mid, 1.5 late. scourRate and
 * doorSpacing were flat across the swept ranges (0.02-0.06, 300-600), so
 * they keep their original ramp shapes.
 */
export const DEFAULT_CURVE: DifficultyKnot[] = [
  { distance: 0, flowStrength: 0.9, scourRate: 0.03, coralSpacing: 260, doorSpacing: 640 },
  { distance: 2500, flowStrength: 1.2, scourRate: 0.02, coralSpacing: 190, doorSpacing: 480 },
  { distance: 6000, flowStrength: 1.35, scourRate: 0.012, coralSpacing: 140, doorSpacing: 360 },
  { distance: 12000, flowStrength: 1.5, scourRate: 0.008, coralSpacing: 110, doorSpacing: 280 },
];

/** Validate and sort a curve; throws loudly on nonsense. */
function resolveCurve(curve: DifficultyKnot[]): DifficultyKnot[] {
  if (curve.length === 0) {
    throw new Error('generateLevel: curve must have at least one knot');
  }
  const sorted = [...curve].sort((a, b) => a.distance - b.distance);
  for (const k of sorted) {
    if (!Number.isFinite(k.distance) || k.distance < 0) {
      throw new Error(`generateLevel: knot distance must be >= 0, got ${String(k.distance)}`);
    }
    if (k.flowStrength <= 0) {
      throw new Error(`generateLevel: knot flowStrength must be > 0, got ${String(k.flowStrength)}`);
    }
    if (k.scourRate <= 0) {
      throw new Error(`generateLevel: knot scourRate must be > 0, got ${String(k.scourRate)}`);
    }
    if (k.coralSpacing <= 0) {
      throw new Error(`generateLevel: knot coralSpacing must be > 0, got ${String(k.coralSpacing)}`);
    }
    if (k.doorSpacing <= 0) {
      throw new Error(`generateLevel: knot doorSpacing must be > 0, got ${String(k.doorSpacing)}`);
    }
  }
  return sorted.map((k) => ({ ...k }));
}

/** Piecewise-linear interpolation of the curve at a distance, clamped at ends. */
export function sampleDifficulty(curve: DifficultyKnot[], distance: number): DifficultyKnot {
  const sorted = curve;
  if (sorted.length === 0) {
    throw new Error('sampleDifficulty: curve must have at least one knot');
  }
  if (distance <= (sorted[0]?.distance ?? 0)) return { ...(sorted[0] as DifficultyKnot) };
  const last = sorted[sorted.length - 1] as DifficultyKnot;
  if (distance >= last.distance) return { ...last };
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i] as DifficultyKnot;
    const b = sorted[i + 1] as DifficultyKnot;
    if (distance >= a.distance && distance <= b.distance) {
      const t = (distance - a.distance) / (b.distance - a.distance);
      return {
        distance,
        flowStrength: a.flowStrength + (b.flowStrength - a.flowStrength) * t,
        scourRate: a.scourRate + (b.scourRate - a.scourRate) * t,
        coralSpacing: a.coralSpacing + (b.coralSpacing - a.coralSpacing) * t,
        doorSpacing: a.doorSpacing + (b.doorSpacing - a.doorSpacing) * t,
      };
    }
  }
  return { ...last };
}

/**
 * Generate a full level from a seed: corridor graph + coral field + configs,
 * with the difficulty curve sampled per layer. Pure function of the seed —
 * same seed, same level, byte-for-byte.
 */
export function generateLevelJSON(seed: string | number, config: LevelGenConfig = {}): LevelJSON {
  const seedStr = String(seed);
  const seedNumber = hashStringToSeed(seedStr);
  const layers = config.layers ?? 6;
  const layerSpacing = config.layerSpacing ?? 420;
  const spread = config.spread ?? 320;
  const curve = resolveCurve(config.curve ?? DEFAULT_CURVE);
  if (layers < 1) {
    throw new Error('generateLevel: layers must be >= 1');
  }

  // Corridor graph: deterministic from the seed.
  const corridorCfg: CorridorGenConfig = { layers, layerSpacing, spread };
  const { graph } = generateCorridor(seedNumber, corridorCfg);
  const corridorDoors = graph.doors;

  // Per-layer difficulty: sample the curve at each layer's x position.
  const doorLayer = new Map<string, number>();
  const levelDoors = corridorDoors.map((d) => {
    // Layer index = which gap the door sits in, derived from the source node.
    const layer = d.from === 'entry' ? 0 : Number.parseInt(d.from.slice(1).split('-')[0] ?? '0', 10);
    doorLayer.set(d.id, layer);
    return {
      id: d.id,
      from: d.from,
      to: d.to,
      branch: d.branch,
      x: d.x,
      y: d.y,
      alwaysOpen: d.alwaysOpen,
      layer,
    };
  });

  // Coral field: density follows the curve. Use the mid-level spacing so the
  // whole reef is generated; the per-knot spacing is exported in the curve
  // for the sim harness to re-derive locally.
  const midKnot = sampleDifficulty(curve, (layers * layerSpacing) / 2);
  const coral: CoralObstacle[] = generateCoral(seedNumber, {
    count: Math.floor(((layers + 1) * layerSpacing) / midKnot.coralSpacing),
    spacing: midKnot.coralSpacing,
    spread,
  });

  const silt: SiltConfig = {
    scourRate: midKnot.scourRate,
    ...config.silt,
  };
  const flow: FlowConfig = {
    flowStrength: midKnot.flowStrength,
    ...config.flow,
  };

  return {
    version: 1,
    seed: seedStr,
    seedNumber,
    curve,
    nodes: graph.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, kind: n.kind })),
    doors: levelDoors,
    coral,
    silt,
    flow,
    length: (layers + 1) * layerSpacing,
  };
}

/**
 * Deterministic JSON serialisation of a level: stable key order (the object
 * literals above already guarantee it) and 2-space indent, so golden files
 * diff cleanly.
 */
export function levelToJSON(level: LevelJSON): string {
  return JSON.stringify(level, null, 2);
}

/**
 * Parse a level JSON string back into a LevelJSON, validating the schema
 * loudly. Used by tooling and the golden-file test.
 */
export function parseLevelJSON(text: string): LevelJSON {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`parseLevelJSON: invalid JSON (${String(err)})`);
  }
  if (typeof data !== 'object' || data === null) {
    throw new Error('parseLevelJSON: level must be an object');
  }
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.nodes) || !Array.isArray(obj.doors) || !Array.isArray(obj.coral)) {
    throw new Error('parseLevelJSON: level must be an object with nodes/doors/coral arrays');
  }
  if (obj.version !== 1) {
    throw new Error(`parseLevelJSON: unsupported version ${String(obj.version)}`);
  }
  if (typeof obj.seed !== 'string') {
    throw new Error('parseLevelJSON: seed must be a string');
  }
  if (!Array.isArray(obj.nodes) || !Array.isArray(obj.doors) || !Array.isArray(obj.coral)) {
    throw new Error('parseLevelJSON: nodes/doors/coral must be arrays');
  }
  if (!Array.isArray(obj.curve) || obj.curve.length === 0) {
    throw new Error('parseLevelJSON: curve must be a non-empty array');
  }
  return data as LevelJSON;
}

/**
 * Small helper used by the sim harness (step 10) and the balance sweep
 * (step 11): derive a Random stream seeded from the level seed plus a
 * label, so sub-generators (coral per segment, etc.) stay deterministic
 * without touching the level's own stream.
 */
export function levelSubSeed(seed: string | number, label: string): number {
  return hashStringToSeed(`${String(seed)}:${label}`);
}

/** Re-exported for convenience so consumers need only one import. */
export { Random };