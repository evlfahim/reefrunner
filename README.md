# ReefRunner

An endless reef runner where the water itself is the mechanic: a live,
divergence-free current field shoves you off line, scours silt off hidden
coral doors, and reroutes the corridor ahead.

## Run it

```bash
npm install
npm test        # vitest across all packages
npm run dev     # web shell (Vite)
npm run build   # type-check + build core, plugin, web
npm run lint    # eslint
npm run gen -- --seed 7          # export a level as JSON
npm run sim -- --seed 7 --seconds 60   # headless sim: metrics + invariants
npm run sweep -- --out metrics.csv     # balance sweep: flow x silt x doors -> CSV
```

## Current status (step 18 of 21)

- `packages/core` — pure, DOM-free deterministic core.
  - **Seeded math** (`src/math.ts`):
    - `hashStringToSeed(str)` — xmur3 string → 32-bit seed.
    - `mulberry32(seed)` — fast deterministic PRNG, floats in [0, 1).
    - `Random` — stateful wrapper: `next/range/int/chance/pick/shuffle`,
      plus `state()/restore()` for replay recording (restore can rewind by
      fast-forwarding from the seed).
    - `Vec2` helpers: `vec2, vecAdd, vecSub, vecScale, vecDot, vecLen,
      vecNorm, vecDist, vecLerp, vecRotate, vecFromAngle, vecClamp,
      vecIsFinite`.
  - **Flow field** (`src/flow.ts`):
    - `FlowField` / `createFlowField(seed, config)` — seeded, deterministic,
      divergence-free current field: curl of a drifting two-octave value-noise
      potential plus a layer of drifting rotational eddies (both layers are
      divergence-free by construction).
    - `sampleFlow(x, y, t)` — pure sampling: no internal state, so call order
      never matters; identical results in any order, in Node or browser.
    - `numericalDivergence(field, x, y, t)` and `flowSpeed(...)` helpers used
      by tests and later by the sim harness.
  - **Silt/visibility field** (`src/silt.ts`):
    - `SiltField` / `createSiltField(flow, doors, config)` — per-door silt
      density in [0, maxDensity], advected and scoured by the flow field:
      fast water strips silt (`scourRate * |v|` per second), slow water lets
      it settle back toward `maxDensity`. Semi-implicit Euler at the fixed
      timestep; no RNG state consumed, so replays are byte-stable.
    - `isDoorRevealed(door, silt, threshold)` — pure rule: revealed once
      local density drops below the threshold (doors can re-bury themselves).
    - `snapshot()/restore()` — serialisable density state for the step-8
      replay recorder.
  - **Corridor graph** (`src/corridor.ts`):
    - `CorridorGraph` / `createCorridorGraph(nodes, doors, config)` — rooms
      (nodes) connected by hidden coral doors (edges). Doors open when the
      silt field reveals them and close when silt settles back over them
      (`closeThreshold`, with hysteresis vs the reveal threshold).
    - Rerouting rule: at most `maxOpenBranches` non-permanent doors stay
      open; when more scour open, the branch closest to re-burying (highest
      density) closes — and latches closed until re-burial, so reroutes
      never flap.
    - `generateCorridor(seed)` — seeded layered generator: entry → junction
      layers → exit, with one permanent "main channel" (`alwaysOpen` doors)
      guaranteeing a reachable exit at all times.
    - BFS queries: `hasExitPath(from)`, `findExitPath(from)` (shortest door
      path), `reachableExits(from)`; `step(dt, t, silt)` emits an event log;
      `snapshot()/restore()` for replays.
  - **Runner physics** (`src/runner.ts`):
    - `Runner` / `createRunner(config, seed)` — the swimmer the current
      shoves around. Semi-implicit Euler at the fixed timestep: advection
      pulls velocity toward the local flow exponentially (swim *with* the
      current and you're fast; fight it and you're slow), linear drag damps
      toward zero, a gentle cruise bias keeps you moving forward, and a hard
      speed clamp bounds everything.
    - Edge-triggered `jump` (vertical kick) and `dash` (forward burst), each
      with a cooldown; held `up`/`down` swim acceleration.
    - **Surge meter** in [0, 1]: cosine alignment between velocity and local
      flow — swimming with the current builds it, fighting it drains it.
    - **Coral collision**: circle-vs-AABB. A hit either bounces the runner
      (pushed out along the shallowest axis, velocity reflected with
      restitution) and spends Surge, or — with no Surge to cover the cost —
      ends the run. Dead runners freeze completely.
    - `generateCoral(seed, config)` — seeded pillar reef; same seed, same
      coral. `snapshot()/restore()` for the step-8 replay recorder; any
      non-finite state throws loudly instead of propagating NaN.
   - **Sim harness** (`src/sim.ts`):
     - `runSim(seed, {seconds, policy, level, dt})` — headless simulation of
       a seeded reef: builds the full world from a `LevelJSON` (flow field,
       silt field, corridor graph, runner + coral) and steps it at the fixed
       timestep. Returns `SimMetrics`: doors found, reroutes, deaths, Surge
       uptime, distance, hits, max flow speed, final snapshot, and any
       invariant violations. Deterministic: same seed → same metrics.
     - Invariants checked every step (recorded, never thrown): **no NaN**
       (runner state, silt densities, flow speeds), **no stuck-in-wall** (a
       living runner never overlaps coral), **bounded flow** (local current
       speed ≤ `MAX_FLOW_SPEED`).
     - Deterministic pilot policies drive the run without a human:
       `pilotPolicy` (dash + coral avoidance), `survivalPolicy` (spends
       Surge to shatter coral), `longRunPolicy` (default: adds a Surge
       budget rule so 60 s runs reach the hidden doors).
     - `buildSimWorld(level)` exposes the assembled world; `formatSimReport`
       renders the CLI output.
   - **CLI** (`scripts/sim.ts`): `npm run sim -- --seed 7 --seconds 60`
      prints doors found, reroutes, deaths, Surge uptime and the invariant
      verdict; exits non-zero if any invariant was violated.
   - **Balance sweep** (`src/sweep.ts`):
     - `runSweep(grid, {seeds, seconds})` — grid-searches the three balance
       knobs (flowStrength x siltRate x doorSpacing): each grid point builds
       a level with those exact values (`buildSweepLevel`, with the corridor
       pruned so hidden doors sit ~`doorSpacing` apart via
       `pruneDoorsToSpacing`) and runs the sim harness on every seed.
       Deterministic: same grid → same rows, same order.
     - `formatSweepCSV(result)` — stable CSV serialisation (header + one row
       per grid point x seed, with a `violations` column).
   - **CLI** (`scripts/sweep.ts`): `npm run sweep -- --out metrics.csv`
     grid-searches the axes (`--flow 0.8,1.2 --silt 0.02,0.04 --doors
     400,600`, defaults give a 2x2x2 grid) and writes `metrics.csv`;
     exits non-zero if any run violated an invariant.
   - **Level generator** (`src/level.ts`):
     - `generateLevelJSON(seed, config)` — seeded, difficulty-curved level
       exported as pure JSON (`LevelJSON`): corridor graph + coral field +
       silt/flow configs. Same seed → byte-identical output.
     - `DEFAULT_CURVE` — piecewise-linear difficulty knots over distance:
       flow strength ramps up, silt scour rate ramps down, coral density and
       door spacing ramp up. `sampleDifficulty(curve, distance)` interpolates
       (clamped at both ends); each corridor layer gets its knot baked into
       the exported JSON.
     - `levelToJSON(level)` / `parseLevelJSON(text)` — stable-key JSON
       serialisation and loud schema validation.
     - `levelSubSeed(seed, label)` — deterministic sub-stream seeds for
       later tooling (sim harness, balance sweep).
   - **CLI** (`scripts/gen.ts`): `npm run gen -- --seed 7` writes
     `packages/core/levels/level-7.json` (or `--out <path>`, or `--stdout`).
     Runs the TypeScript sources directly via Node's type-stripping loader
     (`scripts/register.ts` + `scripts/ts-js-loader.ts`) — no build step.
   - **Replay recorder** (`src/replay.ts`):
     - `ReplayRecorder(seed, {flowConfig, runnerConfig, coralConfig})` —
       builds the world from the seed and logs every fixed-timestep input
       (`step(input)` / `stepSeconds(seconds, inputFor)`), normalised to a
       stable boolean shape so the recorded JSON is byte-stable.
     - `recording()` / `toJSON()` — the shareable replay: seed + configs +
       timestamped input log, pure data, replayable offline.
     - `replay(recording, expectedHash)` — rebuilds the world from the
       recording's own seed/configs, replays every logged input, and
       compares the final snapshot hash. Mismatches are reported (never
       thrown); structurally invalid recordings throw loudly.
     - `snapshotHash(snap)` — FNV-1a fingerprint of a runner snapshot;
       `parseReplay(json)` round-trips the string form.
  - Tests: `packages/core/test/math.test.ts` (18),
    `packages/core/test/flow.test.ts` (13),
    `packages/core/test/silt.test.ts` (11) — hidden at t=0, revealed after a
    known number of simulated seconds under seed `'reef-silt'` (door at
    (300, −500) reveals at t ≈ 9.7 s), bitwise determinism across twin
    fields, bounded density over a 300 s horizon, settling re-buries doors
    in calm water, snapshot/restore round-trip;
    `packages/core/test/corridor.test.ts` (10) — open/close on scour,
    rerouting trims the branch closest to re-burying, BFS exit paths, and
    the invariant that 20 generated seeds keep a reachable exit at every
    sampled time over 60 simulated seconds;
    `packages/core/test/runner.test.ts` (12) — advection toward the flow,
    drag damping, edge-triggered jump/dash with cooldowns, Surge gain/loss
    by alignment, coral bounce (Surge spend) vs coral death, bitwise
    determinism, snapshot/restore round-trip, loud validation, and the
    headline invariant: a no-input runner over 20 seeds never produces NaN
    and always terminates or survives a 60 s horizon (plus a calm-water
    survival check);
    `packages/core/test/replay.test.ts` (10) — the headline replay test:
    recording a 30 s scripted run and replaying it reproduces the final
    snapshot hash exactly (also through a JSON round-trip), tampered input
    logs and swapped seeds fail verification with mismatched hashes, empty
    and mid-run-death replays verify, custom configs replay faithfully,
    invalid recordings throw loudly, and the recorder's world matches a
    hand-built world from the same seed;
    `packages/core/test/level.test.ts` (10) — golden-file tests: seeds `7`
    and `reef` must match the committed JSON under `test/golden/`
    byte-for-byte (regenerate with `npm run gen -- --seed 7 --out
    test/golden/level-7.json` after intentional generator changes), numeric
    and string seeds agree, different seeds differ, the main channel is a
    connected permanent-door chain from entry to exit, the difficulty curve
    is piecewise-linear, clamped and monotonic, and malformed level JSON
    throws loudly;
    `packages/core/test/sim.test.ts` (11) — the headline invariant test:
    20 seeds each run 20 s of headless simulation with zero violations
    (no NaN, no stuck-in-wall, bounded flow), the full metric set is
    reported for every seed, runs are deterministic (same seed → identical
    metrics), numeric/string seeds agree, nonsense durations throw loudly,
    the pilot policies are pure and silent for dead runners, the report
    formatter prints the four headline metrics, and the 60 s seed-7 run
    stays clean and terminates.
    `packages/core/test/sweep.test.ts` (13) — the balance sweep: grid points
    bake their flowStrength/siltRate into the level and prune hidden doors
    to the target spacing (main channel never pruned, input never mutated),
    a 2x2 grid produces deterministic rows in order, CSV serialisation is
    stable and quotes correctly, and the CLI is proven end to end on a 2x2
    grid: it writes a well-formed `metrics.csv` (header + 8 rows) into a
    temp folder and reports zero invariant violations.

## Controls

(Added in step 12–13: movement, jump/dash, flow-arrow overlay on F,
slow-mo current reading on Shift.)

## Architecture

- `packages/core` — pure simulation (no DOM). Everything is seeded and
  deterministic; snapshots and replays are pure data.
- `packages/web` — Vite + Canvas2D shell: renderer, fixed-timestep loop,
  input mapping.
- `packages/plugin` — thin host adapter (`mount(canvasEl)`, `onInput`,
  `tick`, `dispose`) plus a Vite plugin entry.

## Zero-asset presentation

The web shell ships no binary assets — no sprites, no textures, no audio
files. Everything on screen and in your ears is synthesised at runtime:

- **Drifting particle layer** (`packages/web/src/particles.ts`): ambient
  plankton/marine-snow motes advected by the live flow field, seeded per
  level so the drift is deterministic.
- **Door-reveal shimmer**: hidden doors fire a burst of expanding glints
  (pure math) when the current scours them open.
- **WebAudio cues** (`packages/web/src/audio.ts`): swim bubbles (rising
  sine blub), door chimes (two-partial bell) and reroute sweeps (low
  descending tone + noise tail) — all oscillator-synthesised, and a silent
  no-op when WebAudio is unavailable.
- **Screen shake**: a light, bounded, exponentially-decaying jitter when a
  corridor branch closes behind you.

The `docs/*.png` screenshots are generated output (`npm run screenshots`)
and are deliberately not committed — `git ls-files | grep -E '\.(png|mp3|ogg)$'`
returns empty.