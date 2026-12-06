/**
 * The corridor graph: rooms/nodes connected by hidden coral doors.
 *
 * Model (deterministic, DOM-free, replay-safe):
 *  - The corridor is a small directed graph. Nodes are swim lanes / chambers;
 *    DOORS are the edges. A door is traversable only while it is OPEN.
 *  - A door opens when the silt field reveals it (local density below the
 *    reveal threshold) and closes again when silt settles back over it
 *    (density above `closeThreshold`) — so branches genuinely open AND close
 *    mid-run, rerouting the path behind the runner.
 *  - Hysteresis: `closeThreshold > revealThreshold`, so a door flickering
 *    around the reveal boundary doesn't flap every frame.
 *  - Rerouting rule: at most `maxOpenBranches` non-permanent doors may be
 *    open at once. When a new branch scours open, the open branch door with
 *    the highest silt density (the one closest to re-burying) closes — the
 *    branch you were heading for can close behind you.
 *  - INVARIANT: the seeded generator always carves one "main channel" of
 *    permanent doors (`alwaysOpen`), so a BFS from the entry node can reach
 *    an exit node at ALL times, no matter what the silt field is doing.
 *
 * No RNG state is consumed at step time — `step(dt, t, silt)` is a pure
 * function of the graph, the silt densities and the event history, so
 * replays are byte-stable.
 */

import { Random, hashStringToSeed } from './math.js';
import type { SiltDoor, SiltField, SiltConfig } from './silt.js';

/** A swim-lane node in the corridor. */
export interface CorridorNode {
  id: string;
  x: number;
  y: number;
  /** 'entry' = where the runner spawns, 'exit' = a reachable goal, 'junction' otherwise. */
  kind: 'entry' | 'junction' | 'exit';
}

/** A hidden coral door: a directed edge between two nodes. */
export interface CorridorDoor extends SiltDoor {
  from: string;
  to: string;
  /** Branch label, used by the renderer/telegraph to group doors. */
  branch: string;
  /**
   * Permanent doors form the guaranteed main channel: they are always open
   * and are never closed by the rerouting rules.
   */
  alwaysOpen: boolean;
}

/** Tunable knobs for the corridor graph. */
export interface CorridorConfig {
  /** Silt density above which an open door re-buries and closes. Default 0.6. */
  closeThreshold?: number;
  /** Max simultaneously-open non-permanent doors. Default 2. */
  maxOpenBranches?: number;
}

/** Resolved configuration (defaults filled in). */
export interface ResolvedCorridorConfig {
  closeThreshold: number;
  maxOpenBranches: number;
}

/** A state change on a door, emitted by `step` and kept in the event log. */
export interface CorridorEvent {
  /** Simulated time of the change (seconds). */
  t: number;
  doorId: string;
  state: 'open' | 'close';
}

/** Serialisable state of a corridor graph (for snapshots / replay). */
export interface CorridorSnapshot {
  /** Door ids that are open, in door insertion order. */
  openDoors: string[];
  /** Doors latched closed by a reroute, in door insertion order. */
  reroutedClosed: string[];
  /** Full event log so far (open/close transitions, in order). */
  events: CorridorEvent[];
  /** Simulated time in seconds. */
  t: number;
}

/** Knobs for the seeded corridor generator. */
export interface CorridorGenConfig {
  /** Number of junction layers between entry and exit. Default 4. */
  layers?: number;
  /** Horizontal spacing between layers (world units). Default 420. */
  layerSpacing?: number;
  /** Vertical spread of junction nodes. Default 320. */
  spread?: number;
  /** Silt config forwarded to the paired silt field (tests only). */
  silt?: SiltConfig;
  /** Corridor config forwarded to the graph. */
  corridor?: CorridorConfig;
}

/**
 * A seeded corridor graph with scour-driven open/close rerouting.
 * Build with `generateCorridor(seed)` or `createCorridorGraph(...)`, advance
 * with `step(dt, t, silt)`, query with `hasExitPath` / `findExitPath`.
 */
export class CorridorGraph {
  readonly seed: number;
  readonly config: ResolvedCorridorConfig;
  readonly nodes: CorridorNode[];
  readonly doors: CorridorDoor[];
  private readonly nodeById: Map<string, CorridorNode>;
  private readonly doorById: Map<string, CorridorDoor>;
  /** Adjacency: node id -> outgoing (doorId, target) pairs, insertion order. */
  private readonly outgoing: Map<string, { doorId: string; to: string }[]>;
  private readonly openDoors: Set<string>;
  /**
   * Doors closed by the rerouting rule while still scoured clean. They stay
   * latched closed until silt settles back over them (density above
   * closeThreshold), so a reroute can't flap open/close every frame.
   */
  private readonly reroutedClosed: Set<string>;
  private readonly events: CorridorEvent[];
  private time: number;

  constructor(
    nodes: CorridorNode[],
    doors: CorridorDoor[],
    config: CorridorConfig = {},
    seed?: number | string,
  ) {
    this.seed =
      seed !== undefined
        ? typeof seed === 'string'
          ? hashStringToSeed(seed)
          : seed >>> 0
        : 0;
    this.config = {
      closeThreshold: config.closeThreshold ?? 0.6,
      maxOpenBranches: config.maxOpenBranches ?? 2,
    };
    if (this.config.closeThreshold <= 0 || this.config.closeThreshold > 1) {
      throw new Error('closeThreshold must be in (0, 1]');
    }
    if (!Number.isInteger(this.config.maxOpenBranches) || this.config.maxOpenBranches < 0) {
      throw new Error('maxOpenBranches must be a non-negative integer');
    }
    this.nodes = nodes.map((n) => ({ ...n }));
    this.doors = doors.map((d) => ({ ...d }));
    this.nodeById = new Map(this.nodes.map((n) => [n.id, n]));
    this.doorById = new Map(this.doors.map((d) => [d.id, d]));
    if (this.nodeById.size !== this.nodes.length) {
      throw new Error('corridor: duplicate node ids');
    }
    if (this.doorById.size !== this.doors.length) {
      throw new Error('corridor: duplicate door ids');
    }
    this.outgoing = new Map();
    for (const d of this.doors) {
      const from = this.nodeById.get(d.from);
      const to = this.nodeById.get(d.to);
      if (!from || !to) {
        throw new Error(`corridor: door ${d.id} references unknown node`);
      }
      let list = this.outgoing.get(d.from);
      if (!list) {
        list = [];
        this.outgoing.set(d.from, list);
      }
      list.push({ doorId: d.id, to: d.to });
    }
    this.openDoors = new Set();
    for (const d of this.doors) {
      if (d.alwaysOpen) this.openDoors.add(d.id);
    }
    this.reroutedClosed = new Set();
    this.events = [];
    this.time = 0;
  }

  /** Current simulated time in seconds. */
  get t(): number {
    return this.time;
  }

  /** Event log so far (open/close transitions). */
  get eventLog(): readonly CorridorEvent[] {
    return this.events;
  }

  /** True when a door is currently traversable. */
  isOpen(doorId: string): boolean {
    if (!this.doorById.has(doorId)) {
      throw new Error(`isOpen: unknown door ${doorId}`);
    }
    return this.openDoors.has(doorId);
  }

  /** Outgoing edges from a node (all of them; check `isOpen` to traverse). */
  neighbors(nodeId: string): { doorId: string; to: string }[] {
    if (!this.nodeById.has(nodeId)) {
      throw new Error(`neighbors: unknown node ${nodeId}`);
    }
    return this.outgoing.get(nodeId) ?? [];
  }

  /**
   * Advance the graph by dt seconds using the current silt field:
   *  1. reveal -> open, re-burial (density > closeThreshold) -> close;
   *  2. rerouting: if more than `maxOpenBranches` non-permanent doors are
   *     open, close the open one with the highest density (closest to
   *     re-burying), which reroutes the corridor behind the runner.
   * Returns the events emitted this step (empty most steps).
   */
  step(dt: number, t: number, silt: SiltField): CorridorEvent[] {
    if (!Number.isFinite(dt) || dt < 0) {
      throw new Error(`step: dt must be a non-negative finite number, got ${String(dt)}`);
    }
    const emitted: CorridorEvent[] = [];
    const { closeThreshold } = this.config;

    for (const door of this.doors) {
      if (door.alwaysOpen) continue; // main channel: never closes
      const density = silt.densityAt(door);
      const open = this.openDoors.has(door.id);
      if (!open) {
        if (this.reroutedClosed.has(door.id)) {
          // Latched closed by a reroute: only re-burial releases the latch.
          if (density > closeThreshold) this.reroutedClosed.delete(door.id);
        } else if (density < closeThreshold - 1e-12 && silt.isDoorRevealed(door)) {
          this.openDoors.add(door.id);
          emitted.push({ t, doorId: door.id, state: 'open' });
        }
      } else if (density > closeThreshold) {
        this.openDoors.delete(door.id);
        emitted.push({ t, doorId: door.id, state: 'close' });
      }
    }

    // Rerouting rule: trim open branches down to maxOpenBranches, closing the
    // open branch door with the highest density first (tie-break: id order,
    // which is deterministic).
    const openBranches = this.doors.filter(
      (d) => !d.alwaysOpen && this.openDoors.has(d.id),
    );
    if (openBranches.length > this.config.maxOpenBranches) {
      const byDensity = [...openBranches].sort((a, b) => {
        const da = silt.densityAt(a);
        const db = silt.densityAt(b);
        return db - da || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      });
      for (let i = 0; i < openBranches.length - this.config.maxOpenBranches; i++) {
        const door = byDensity[i] as CorridorDoor;
        this.openDoors.delete(door.id);
        this.reroutedClosed.add(door.id);
        emitted.push({ t, doorId: door.id, state: 'close' });
      }
    }

    this.events.push(...emitted);
    this.time = t;
    return emitted;
  }

  /**
   * BFS over open doors from `fromId`. Returns the list of exit nodes
   * reachable right now (empty if the corridor is cut off).
   */
  reachableExits(fromId: string): string[] {
    const seen = new Set<string>([fromId]);
    const queue: string[] = [fromId];
    const exits: string[] = [];
    while (queue.length > 0) {
      const node = queue.shift() as string;
      for (const edge of this.neighbors(node)) {
        if (!this.openDoors.has(edge.doorId) || seen.has(edge.to)) continue;
        seen.add(edge.to);
        const n = this.nodeById.get(edge.to);
        if (n?.kind === 'exit') exits.push(edge.to);
        queue.push(edge.to);
      }
    }
    return exits;
  }

  /** True when at least one exit node is reachable from `fromId` right now. */
  hasExitPath(fromId: string): boolean {
    return this.reachableExits(fromId).length > 0;
  }

  /**
   * BFS shortest path of door ids from `fromId` to the nearest exit, or null
   * when no exit is reachable. Deterministic (insertion-order adjacency).
   */
  findExitPath(fromId: string): string[] | null {
    const prev = new Map<string, { node: string; doorId: string }>();
    const seen = new Set<string>([fromId]);
    const queue: string[] = [fromId];
    let goal: string | null = null;
    while (queue.length > 0 && goal === null) {
      const node = queue.shift() as string;
      for (const edge of this.neighbors(node)) {
        if (!this.openDoors.has(edge.doorId) || seen.has(edge.to)) continue;
        seen.add(edge.to);
        prev.set(edge.to, { node, doorId: edge.doorId });
        if (this.nodeById.get(edge.to)?.kind === 'exit') {
          goal = edge.to;
          break;
        }
        queue.push(edge.to);
      }
    }
    if (goal === null) return null;
    const path: string[] = [];
    let cursor = goal;
    while (cursor !== fromId) {
      const p = prev.get(cursor);
      if (!p) throw new Error('findExitPath: broken path reconstruction');
      path.push(p.doorId);
      cursor = p.node;
    }
    return path.reverse();
  }

  /** Serialisable snapshot (open doors in insertion order + event log). */
  snapshot(): CorridorSnapshot {
    return {
      openDoors: this.doors.filter((d) => this.openDoors.has(d.id)).map((d) => d.id),
      reroutedClosed: this.doors
        .filter((d) => this.reroutedClosed.has(d.id))
        .map((d) => d.id),
      events: this.events.map((e) => ({ ...e })),
      t: this.time,
    };
  }

  /** Restore a snapshot taken from an identically-built graph. */
  restore(snap: CorridorSnapshot): void {
    const known = new Set(this.doors.map((d) => d.id));
    for (const id of snap.openDoors) {
      if (!known.has(id)) {
        throw new Error(`restore: snapshot references unknown door ${id}`);
      }
    }
    for (const id of snap.reroutedClosed) {
      if (!known.has(id)) {
        throw new Error(`restore: snapshot references unknown door ${id}`);
      }
    }
    for (const e of snap.events) {
      if (!known.has(e.doorId)) {
        throw new Error(`restore: event references unknown door ${e.doorId}`);
      }
      const state: string = e.state;
      if (state !== 'open' && state !== 'close') {
        throw new Error(`restore: invalid event state ${state}`);
      }
    }
    this.openDoors.clear();
    for (const d of this.doors) {
      if (d.alwaysOpen) this.openDoors.add(d.id);
    }
    for (const id of snap.openDoors) {
      this.openDoors.add(id);
    }
    this.reroutedClosed.clear();
    for (const id of snap.reroutedClosed) {
      this.reroutedClosed.add(id);
    }
    this.events.length = 0;
    this.events.push(...snap.events.map((e) => ({ ...e })));
    this.time = snap.t;
  }
}

/** Build a corridor graph from explicit nodes/doors. */
export function createCorridorGraph(
  nodes: CorridorNode[],
  doors: CorridorDoor[],
  config?: CorridorConfig,
  seed?: number | string,
): CorridorGraph {
  return new CorridorGraph(nodes, doors, config, seed);
}

/**
 * Seeded corridor generator: a layered graph (entry -> junction layers ->
 * exit) where every junction layer offers 1-3 parallel branches. One path
 * through the layers is carved as the permanent "main channel"
 * (`alwaysOpen` doors), guaranteeing a reachable exit at all times; the
 * remaining doors are hidden branches that open/close with the silt field.
 */
export function generateCorridor(seed: number | string, config: CorridorGenConfig = {}): {
  graph: CorridorGraph;
  doors: SiltDoor[];
  siltConfig: SiltConfig;
} {
  const rng = new Random(seed);
  const layers = config.layers ?? 4;
  const layerSpacing = config.layerSpacing ?? 420;
  const spread = config.spread ?? 320;
  if (layers < 1) {
    throw new Error('generateCorridor: layers must be >= 1');
  }

  const nodes: CorridorNode[] = [{ id: 'entry', x: 0, y: 0, kind: 'entry' }];
  // layerNodes[i] = node ids in layer i+1 (layers are 1..layers)
  const layerNodes: string[][] = [];
  for (let layer = 1; layer <= layers; layer++) {
    const count = rng.int(1, 3);
    const ids: string[] = [];
    for (let k = 0; k < count; k++) {
      const id = `n${String(layer)}-${String(k)}`;
      nodes.push({
        id,
        x: layer * layerSpacing,
        y: rng.int(-spread, spread),
        kind: 'junction',
      });
      ids.push(id);
    }
    layerNodes.push(ids);
  }
  nodes.push({ id: 'exit', x: (layers + 1) * layerSpacing, y: 0, kind: 'exit' });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const doors: CorridorDoor[] = [];
  let doorCounter = 0;

  const addDoors = (fromIds: string[], toIds: string[], branch: string) => {
    // Every node in `fromIds` gets at least one door into `toIds`, so no
    // junction is a dead end; extra doors add parallel branches.
    for (const from of fromIds) {
      const target = rng.pick<string>(toIds);
      doors.push(makeDoor(from, target, branch));
    }
    // Extra parallel branches (never more than one per from->to pair).
    const extra = rng.int(0, Math.max(0, toIds.length * 2 - fromIds.length));
    for (let i = 0; i < extra; i++) {
      const from = rng.pick<string>(fromIds);
      const target = rng.pick<string>(toIds);
      if (doors.some((d) => d.from === from && d.to === target)) continue;
      doors.push(makeDoor(from, target, branch));
    }
  };

  const makeDoor = (from: string, to: string, branch: string): CorridorDoor => {
    const a = nodeById.get(from) as CorridorNode;
    const b = nodeById.get(to) as CorridorNode;
    const id = `door-${String(doorCounter++)}`;
    return {
      id,
      from,
      to,
      branch,
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      alwaysOpen: false,
    };
  };

  // Carve the main channel first: one node per layer, entry -> ... -> exit.
  // The main channel visits one node per layer: entry -> l1 -> l2 -> ... -> exit.
  const channel: string[] = ['entry'];
  for (const ids of layerNodes) {
    channel.push(rng.pick<string>(ids));
  }
  channel.push('exit');
  for (let i = 0; i + 1 < channel.length; i++) {
    const from = channel[i] ?? 'entry';
    const to = channel[i + 1] ?? 'exit';
    const door = makeDoor(from, to, 'main');
    door.alwaysOpen = true;
    doors.push(door);
  }

  // Then the hidden branches between consecutive layers.
  for (let i = 0; i < layers; i++) {
    const fromIds = i === 0 ? ['entry'] : (layerNodes[i - 1] ?? []);
    const toIds = i === layers - 1 ? ['exit'] : (layerNodes[i + 1] ?? []);
    addDoors(fromIds, toIds, `branch-${String(i)}`);
  }

  // De-duplicate: the main-channel door may coincide with a branch door.
  const seen = new Set<string>();
  const uniqueDoors: CorridorDoor[] = [];
  for (const d of doors) {
    const key = `${d.from}->${d.to}`;
    if (seen.has(key)) {
      // Merge: if either copy is permanent, the edge is permanent.
      const existing = uniqueDoors.find((u) => u.from === d.from && u.to === d.to);
      if (existing && d.alwaysOpen) existing.alwaysOpen = true;
      continue;
    }
    seen.add(key);
    uniqueDoors.push(d);
  }

  const graph = new CorridorGraph(nodes, uniqueDoors, config.corridor ?? {}, seed);
  return { graph, doors: uniqueDoors, siltConfig: config.silt ?? {} };
}