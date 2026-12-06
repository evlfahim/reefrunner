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
```

## Current status (step 5 of 17)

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
  - Tests: `packages/core/test/math.test.ts` (18),
    `packages/core/test/flow.test.ts` (13),
    `packages/core/test/silt.test.ts` (11) — hidden at t=0, revealed after a
    known number of simulated seconds under seed `'reef-silt'` (door at
    (300, −500) reveals at t ≈ 9.7 s), bitwise determinism across twin
    fields, bounded density over a 300 s horizon, settling re-buries doors
    in calm water, snapshot/restore round-trip.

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