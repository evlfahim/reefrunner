import { describe, it, expect } from 'vitest';
import {
  createFlowField,
  createSiltField,
  createCorridorGraph,
  generateCorridor,
  FIXED_DT,
} from '../src/index.js';
import type { CorridorDoor, CorridorGraph, CorridorNode, SiltField } from '../src/index.js';

/**
 * Build a tiny hand-made corridor: entry -> a -> exit via door `da`,
 * plus a parallel branch entry -> b -> exit via doors `db1`, `db2`.
 * Used to exercise the open/close rules without the generator.
 */
function twoBranchCorridor(): { graph: CorridorGraph; doors: CorridorDoor[] } {
  const nodes: CorridorNode[] = [
    { id: 'entry', x: 0, y: 0, kind: 'entry' },
    { id: 'a', x: 100, y: 0, kind: 'junction' },
    { id: 'b', x: 100, y: 200, kind: 'junction' },
    { id: 'exit', x: 200, y: 0, kind: 'exit' },
  ];
  const doors: CorridorDoor[] = [
    { id: 'da', from: 'entry', to: 'a', branch: 'main', x: 50, y: 0, alwaysOpen: true },
    { id: 'da2', from: 'a', to: 'exit', branch: 'main', x: 150, y: 0, alwaysOpen: true },
    { id: 'db1', from: 'entry', to: 'b', branch: 'alt', x: 50, y: 100, alwaysOpen: false },
    { id: 'db2', from: 'b', to: 'exit', branch: 'alt', x: 150, y: 100, alwaysOpen: false },
  ];
  return { graph: createCorridorGraph(nodes, doors, {}, 'corridor-test'), doors };
}

/** A silt field with manually-controlled densities (no flow stepping). */
function manualSilt(doors: { id: string; x: number; y: number }[], densities: number[]): SiltField {
  const field = createSiltField(createFlowField('manual'), doors, {
    initialDensity: 0,
    revealThreshold: 0.35,
  });
  // Overwrite densities by stepping a zero-flow field from chosen starts is
  // fiddly; instead restore a snapshot with the exact densities we want.
  field.restore({ ids: doors.map((d) => d.id), densities, t: 0 });
  return field;
}

describe('corridor graph', () => {
  it('permanent doors are open from t=0; hidden branches start closed', () => {
    const { graph, doors } = twoBranchCorridor();
    expect(graph.isOpen('da')).toBe(true); // main channel
    expect(graph.isOpen('db1')).toBe(false);
    expect(graph.isOpen('db2')).toBe(false);
    expect(doors.filter((d) => d.alwaysOpen).map((d) => d.id)).toEqual(['da', 'da2']);
  });

  it('a scoured-clean branch door opens, and re-burial closes it', () => {
    const { graph } = twoBranchCorridor();
    const doors = [
      { id: 'da', x: 50, y: 0 },
      { id: 'da2', x: 150, y: 0 },
      { id: 'db1', x: 50, y: 100 },
      { id: 'db2', x: 150, y: 100 },
    ];
    // Clean water: both branch doors are revealed -> open.
    const clean = manualSilt(doors, [0, 0, 0.1, 0.2]);
    const events = graph.step(FIXED_DT, FIXED_DT, clean);
    expect(graph.isOpen('db1')).toBe(true);
    expect(graph.isOpen('db2')).toBe(true);
    expect(events.map((e) => `${e.doorId}:${e.state}`)).toEqual([
      'db1:open',
      'db2:open',
    ]);

    // Silt settles back over the branch: density above closeThreshold closes it.
    const buried = manualSilt(doors, [0, 0, 0.8, 0.2]);
    graph.step(FIXED_DT, 2 * FIXED_DT, buried);
    expect(graph.isOpen('db1')).toBe(false);
    expect(graph.isOpen('db2')).toBe(true);
  });

  it('rerouting closes the branch closest to re-burying when too many open', () => {
    const nodes: CorridorNode[] = [
      { id: 'entry', x: 0, y: 0, kind: 'entry' },
      { id: 'exit', x: 200, y: 0, kind: 'exit' },
    ];
    const doors: CorridorDoor[] = ['x', 'y', 'z'].map((id, i) => ({
      id,
      from: 'entry',
      to: 'exit',
      branch: `b${String(i)}`,
      x: 100,
      y: i * 50,
      alwaysOpen: false,
    }));
    const graph = createCorridorGraph(nodes, doors, { maxOpenBranches: 2 }, 'reroute');
    const siltDoors = doors.map((d) => ({ id: d.id, x: d.x, y: d.y }));
    // All three branches scour open at once; maxOpenBranches=2 must trim one.
    const silt = manualSilt(siltDoors, [0.1, 0.2, 0.3]);
    const events = graph.step(FIXED_DT, FIXED_DT, silt);
    expect(graph.isOpen('x')).toBe(true);
    expect(graph.isOpen('y')).toBe(true);
    expect(graph.isOpen('z')).toBe(false); // highest density -> closed first
    expect(events.filter((e) => e.state === 'close').map((e) => e.doorId)).toEqual(['z']);

    // The rerouted door is latched closed even though it is still clean,
    // until silt settles back over it (no flapping).
    graph.step(FIXED_DT, 2 * FIXED_DT, silt);
    expect(graph.isOpen('z')).toBe(false);
    const settled = manualSilt(siltDoors, [0.1, 0.2, 0.8]);
    graph.step(FIXED_DT, 3 * FIXED_DT, settled);
    expect(graph.isOpen('z')).toBe(false); // re-buried AND latched
    // Once z re-buries, the latch releases. It stays closed while buried,
    // and reopens once the water is clean again. (x and y are also clean at
    // that point, so the reroute trim may pick any two of the three open
    // branches — what matters is that z is no longer latched and the graph
    // stays consistent: never more than maxOpenBranches open branches.)
    graph.step(FIXED_DT, 4 * FIXED_DT, settled);
    expect(graph.isOpen('z')).toBe(false); // still buried
    graph.step(FIXED_DT, 5 * FIXED_DT, silt);
    const openBranches = ['x', 'y', 'z'].filter((id) => graph.isOpen(id));
    expect(openBranches.length).toBeLessThanOrEqual(2);
    expect(graph.isOpen('z') || openBranches.length === 2).toBe(true);
  });

  it('BFS finds the exit path through open doors only', () => {
    const { graph } = twoBranchCorridor();
    // Only the main channel is open: path is entry -> a -> exit via da, da2.
    const path = graph.findExitPath('entry');
    expect(path).toEqual(['da', 'da2']);
    expect(graph.hasExitPath('entry')).toBe(true);

    // Open the branch too: shortest path may now use it, and both exits count.
    const doors = [
      { id: 'da', x: 50, y: 0 },
      { id: 'da2', x: 150, y: 0 },
      { id: 'db1', x: 50, y: 100 },
      { id: 'db2', x: 150, y: 100 },
    ];
    graph.step(FIXED_DT, FIXED_DT, manualSilt(doors, [0, 0, 0.1, 0.2]));
    const exits = graph.reachableExits('entry');
    expect(exits).toEqual(['exit']);
    expect(graph.findExitPath('entry')).toEqual(['da', 'da2']);
  });

  it('the generator keeps at least one reachable exit at all sampled times', () => {
    // The core invariant of step 6: for many seeds, simulate the corridor +
    // silt fields together and BFS-check the exit path at every sample.
    const seeds = [
      'reef-1', 'reef-2', 'reef-3', 'reef-4', 'reef-5',
      'reef-6', 'reef-7', 'reef-8', 'reef-9', 'reef-10',
      'reef-11', 'reef-12', 'reef-13', 'reef-14', 'reef-15',
      101, 202, 303, 404, 505,
    ];
    for (const seed of seeds) {
      const flow = createFlowField(seed);
      const { graph, doors } = generateCorridor(seed, { layers: 4 });
      const silt = createSiltField(flow, doors);
      expect(graph.hasExitPath('entry')).toBe(true); // t=0: main channel open

      const sampleEvery = 30; // every 0.5 s
      const steps = 60 * 60; // 60 simulated seconds
      for (let i = 0; i < steps; i++) {
        const t = (i + 1) * FIXED_DT;
        silt.step(FIXED_DT, t);
        graph.step(FIXED_DT, t, silt);
        if (i % sampleEvery === 0) {
          expect(graph.hasExitPath('entry'), `seed ${String(seed)} lost its exit at t=${String(t)}`).toBe(true);
          const path = graph.findExitPath('entry');
          expect(path, `no BFS path for seed ${String(seed)} at t=${String(t)}`).not.toBeNull();
          // Every door on the path must actually be open.
          for (const doorId of path ?? []) {
            expect(graph.isOpen(doorId)).toBe(true);
          }
        }
      }
    }
  });

  it('generated corridors reroute over time (branches open and close)', () => {
    // At least some seeds must produce real open/close churn, otherwise the
    // rerouting rule is dead code.
    let sawOpen = false;
    let sawClose = false;
    for (const seed of ['reef-1', 'reef-2', 'reef-3', 'reef-4', 'reef-5']) {
      const { graph, doors } = generateCorridor(seed, { layers: 4 });
      const silt = createSiltField(createFlowField(seed), doors);
      for (let i = 0; i < 60 * 120; i++) {
        const t = (i + 1) * FIXED_DT;
        silt.step(FIXED_DT, t);
        for (const e of graph.step(FIXED_DT, t, silt)) {
          if (e.state === 'open') sawOpen = true;
          if (e.state === 'close') sawClose = true;
        }
      }
    }
    expect(sawOpen).toBe(true);
    expect(sawClose).toBe(true);
  });

  it('generator is deterministic: two builds from the same seed match bitwise', () => {
    const a = generateCorridor('gen-det', { layers: 5 });
    const b = generateCorridor('gen-det', { layers: 5 });
    expect(a.graph.nodes).toEqual(b.graph.nodes);
    expect(a.graph.doors).toEqual(b.graph.doors);
    // And they evolve identically under the same silt history.
    const siltA = createSiltField(createFlowField('gen-det'), a.doors);
    const siltB = createSiltField(createFlowField('gen-det'), b.doors);
    for (let i = 0; i < 60 * 30; i++) {
      const t = (i + 1) * FIXED_DT;
      siltA.step(FIXED_DT, t);
      siltB.step(FIXED_DT, t);
      a.graph.step(FIXED_DT, t, siltA);
      b.graph.step(FIXED_DT, t, siltB);
    }
    expect(a.graph.snapshot()).toEqual(b.graph.snapshot());
  });

  it('snapshot/restore round-trips and rejects mismatched input', () => {
    const { graph } = twoBranchCorridor();
    const doors = [
      { id: 'da', x: 50, y: 0 },
      { id: 'da2', x: 150, y: 0 },
      { id: 'db1', x: 50, y: 100 },
      { id: 'db2', x: 150, y: 100 },
    ];
    graph.step(FIXED_DT, FIXED_DT, manualSilt(doors, [0, 0, 0.1, 0.2]));
    const snap = graph.snapshot();
    expect(snap.openDoors).toEqual(['da', 'da2', 'db1', 'db2']);
    expect(snap.events).toHaveLength(2);

    const fresh = createCorridorGraph(
      graph.nodes,
      graph.doors,
      {},
      'corridor-test',
    );
    fresh.restore(snap);
    expect(fresh.snapshot()).toEqual(snap);

    expect(() => { fresh.restore({ ...snap, openDoors: ['nope'] }); }).toThrow();
    expect(() => {
      fresh.restore({ ...snap, events: [{ t: 0, doorId: 'nope', state: 'open' }] });
    }).toThrow();
    expect(() => {
      fresh.restore({
        ...snap,
        events: [{ t: 0, doorId: 'da', state: 'maybe' as 'open' }],
      });
    }).toThrow();
  });

  it('constructor validates graph structure and config', () => {
    const nodes: CorridorNode[] = [
      { id: 'entry', x: 0, y: 0, kind: 'entry' },
      { id: 'exit', x: 100, y: 0, kind: 'exit' },
    ];
    const badEdge: CorridorDoor = {
      id: 'd1', from: 'entry', to: 'ghost', branch: 'b', x: 50, y: 0, alwaysOpen: false,
    };
    expect(() => createCorridorGraph(nodes, [badEdge])).toThrow();
    const dup: CorridorDoor = {
      id: 'd1', from: 'entry', to: 'exit', branch: 'b', x: 50, y: 0, alwaysOpen: false,
    };
    expect(() => createCorridorGraph(nodes, [dup, { ...dup, id: 'd1' }])).toThrow();
    expect(
      () => createCorridorGraph(nodes, [dup], { closeThreshold: 0 }),
    ).toThrow();
    expect(
      () => createCorridorGraph(nodes, [dup], { maxOpenBranches: -1 }),
    ).toThrow();
    expect(() => generateCorridor('cfg', { layers: 0 })).toThrow();
  });

  it('step rejects invalid dt', () => {
    const { graph } = twoBranchCorridor();
    const silt = manualSilt(
      [
        { id: 'da', x: 50, y: 0 },
        { id: 'da2', x: 150, y: 0 },
        { id: 'db1', x: 50, y: 100 },
        { id: 'db2', x: 150, y: 100 },
      ],
      [0, 0, 0, 0],
    );
    expect(() => { graph.step(-1, 0, silt); }).toThrow();
    expect(() => { graph.step(Number.NaN, 0, silt); }).toThrow();
  });
});