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

## Current status (step 3 of 17)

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
  - Tests: `packages/core/test/math.test.ts` — determinism across 1000
    draws, identical streams from the same seed, bounds checks, vec2 math.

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