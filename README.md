# ReefRunner

An endless reef runner where the water itself is the mechanic: a live, divergence-free current field shoves you off line, scours silt off hidden coral doors, and reroutes the corridor ahead — so you read the flow instead of just tapping at the right time.

![Flow-arrow overlay: the live current field drawn as arrows over the reef](docs/shot-1-flow-overlay.png)
![Slow-mo current reading: hold Shift to slow time and read the flow](docs/shot-2-slow-mo.png)
![Pre-reroute telegraph: a 3-beat ring pulse warns before a door opens or a branch closes](docs/shot-3-telegraph.png)

*The three screenshots above are generated output (`npm run screenshots`, headless Chromium) — the only PNGs in the repo. The game itself ships zero binary assets: every particle, shimmer and sound is synthesised at runtime.*

## Why ReefRunner, not another runner

| | Temple Run / Subway Surfers clones | Flow-field toys | Canvas demos with no core | ReefRunner |
|---|---|---|---|---|
| Water is… | a texture | the whole show, but nothing happens | decoration | **the mechanic**: it pushes you, scours doors, reroutes the path |
| Lanes / path | fixed lanes | n/a | ad hoc | corridor graph that **rewires mid-run** |
| Determinism | none | none | none — bugs can't be reproduced | seeded, bitwise-deterministic; every run replays from a ~200-char string |
| Testable | no | no | no | 165 vitest tests: divergence bounds, reachable-exit invariants, replay hashes, golden levels |
| Sharing seeds | needs a server / paid service | n/a | n/a | seeds are pure data — replay offline |
| Embedding | none | none | none | DOM-free core + plugin adapter + headless bot mode |

## Features

- **Seeded, deterministic flow field** — curl-noise + drifting eddies, divergence-free by construction, sampled identically in browser and Node.
- **Current-as-force** — advection, drag and updrafts push the runner; swimming *with* the current builds a **Surge meter**, fighting it drains it. Surge is currency: it pays for coral hits or the run ends.
- **Silt / visibility** — hidden coral doors are invisible until the local flow scours their silt below a threshold, then they shimmer open (and can re-bury).
- **Path rerouting** — opened doors rewire a corridor graph mid-run; the branch you were heading for can close behind you, telegraphed by a 3-beat ring pulse.
- **Readability tools** — flow-arrow overlay (`F`), slow-mo current reading (hold `Shift`), pre-reroute telegraph (`V`). Pure presentation; replays stay byte-stable.
- **Headless sim harness** — `npm run sim -- --seed 7 --seconds 60` prints doors found, reroutes, deaths and Surge uptime.
- **Replay recorder** — seed + timestamped input log, with a byte-stable `replay()` verifier.
- **Level generator** — difficulty-curved, exported as JSON, golden-file tested.
- **Balance sweep CLI** — grid-search flow strength × silt rate × door spacing, emit a metrics CSV.
- **Zero-asset presentation** — Canvas2D particles, WebAudio-synthesised bubbles and door chimes, light screen shake. No downloads.
- **DOM-free core** — the whole game can be embedded, tested, or driven by a bot.

## Install and run

Requires Node 20+.

```bash
npm install
npm run dev     # web shell (Vite) — open the printed URL
```

Other useful commands:

```bash
npm test          # vitest across all packages (core, web, plugin)
npm run build     # type-check + build core, plugin, web
npm run lint      # eslint across the repo
npm run smoke     # build-free smoke check that the web bundle loads
npm run gen -- --seed 7              # export a level as JSON
npm run sim -- --seed 7 --seconds 60 # headless sim: doors, reroutes, deaths, Surge uptime
npm run sweep -- --out metrics.csv   # balance sweep: flow x silt x doors -> CSV
npm run screenshots                  # regenerate docs/*.png (needs headless Chromium)
```

### Controls

| Input | Verb |
|---|---|
| `W` / `↑` (hold) | swim up |
| `S` / `↓` (hold) | swim down |
| `Space` / `W` / `↑` (press) | jump (vertical kick, cooldown) |
| `Shift` (press) | dash (forward burst, cooldown) |
| pointer press on canvas | jump; a second press while held = dash |
| `F` | toggle the flow-arrow overlay |
| `Shift` (hold) | slow-mo current reading (vignette + label; dash still fires) |
| `V` | toggle the pre-reroute telegraph pulse |

## The mechanic: flow → silt → doors → reroute

The reef is driven by one live field, and every system reads from it:

1. **Flow field** (`packages/core/src/flow.ts`) — a seeded, deterministic, *divergence-free* current: the curl of a drifting two-octave value-noise potential plus a layer of drifting rotational eddies. `sampleFlow(x, y, t)` is pure: no internal state, identical results in Node and browser, order-independent.
2. **Current-as-force** (`runner.ts`) — the runner is advected by the local flow: swim *with* the current and you're fast; fight it and you're slow. The **Surge meter** tracks your cosine alignment with the flow and pays for coral hits.
3. **Silt / visibility** (`silt.ts`) — fast water strips silt (`scourRate * |v|` per second); calm water lets it settle back. A door is revealed once its local silt drops below a threshold — and can re-bury. Reading the flow *is* finding the doors.
4. **Corridor rerouting** (`corridor.ts`) — doors are edges in a corridor graph. Opened doors rewire the path mid-run; when too many open, the branch closest to re-burying closes behind you (latched, so reroutes never flap). A permanent "main channel" guarantees a reachable exit at all times (BFS-tested across 20 seeds over 60 simulated seconds).
5. **Telegraph** — a 3-beat ring pulse warns you just before a door reveals or a branch closes, so reroutes are readable, not surprising.

Because the whole world is a pure function of `(seed, input log)`, every run is reproducible from a ~200-char string: the replay recorder (`replay.ts`) logs timestamped inputs, and `replay()` re-runs them and compares the final snapshot hash.

### Mechanic liveness (sweep-tuned, verifiable)

The default difficulty curve was tuned by the balance sweep
(`npm run sweep -- --flow 0.8,1.2,1.6 --silt 0.02,0.04,0.06 --doors
300,450,600 --seeds 7,reef --seconds 60`): `flowStrength` is the dominant
liveness knob — 0.8 leaves the current too weak to scour doors reliably
(surge uptime 0.02–0.28), 1.6 shoves the runner off line (deaths, uptime
~0.19), while **1.2 is the sweet spot** (no deaths, surge uptime
0.68–0.81). `siltRate` and `doorSpacing` were flat across the swept ranges,
so the curve keeps its original ramp shapes and is now centred on 1.2
(0.9 early → 1.2 mid → 1.5 late).

With those defaults, 60-second headless runs report:

| seed  | doors found | reroutes | deaths | surge uptime | max flow speed |
|-------|-------------|----------|--------|--------------|----------------|
| `7`   | 8           | 6        | 0      | 92.6%        | 26.0 u/s       |
| `reef`| 14          | 12       | 0      | 73.7%        | 41.6 u/s       |

Across the 20 `sim-*` seeds (the integration-test population): 260 doors
found, 220 reroutes, median surge uptime ≈ 0.33, mean ≈ 0.40 — all
invariant-clean. Reproduce with `npm run sim -- --seed 7 --seconds 60` or
`npm test` (the liveness thresholds are asserted in
`packages/core/test/sim.test.ts`).

## Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                        packages/core                          │
│  pure, DOM-free, deterministic — zero runtime dependencies    │
│                                                                │
│  math.ts      seeded RNG (mulberry32), hash-to-seed, Vec2      │
│  flow.ts      curl-noise + eddies -> sampleFlow(x, y, t)       │
│  silt.ts      silt advected/scoured by flow; isDoorRevealed    │
│  corridor.ts  door graph, open/close, rerouting, BFS exits     │
│  runner.ts    advection, drag, jump/dash, coral, Surge meter   │
│  level.ts     difficulty-curved level generator -> LevelJSON   │
│  sim.ts       headless world builder + metrics + invariants    │
│  replay.ts    input recorder + byte-stable replay verifier     │
│  sweep.ts     balance grid-search -> metrics CSV               │
│  scripts/     gen / sim / sweep CLIs (run TS directly)         │
└───────────────▲──────────────────────────▲─────────────────────┘
                │                          │
┌───────────────┴──────────────┐  ┌────────┴─────────────────────┐
│        packages/web          │  │       packages/plugin        │
│  Vite + Canvas2D shell       │  │  host-agnostic adapter       │
│                              │  │                              │
│  render.ts   particles,      │  │  index.ts  ReefRunnerPlugin: │
│              shimmer, HUD    │  │    mount / onInput / tick /  │
│  loop.ts     fixed-timestep  │  │    dispose; headless adapter │
│              loop + alpha    │  │  vite.ts   reefRunnerPlugin()│
│  input.ts    key/pointer ->  │  │            dev-page injector │
│              RunnerInput     │  │  manifest.json  host config  │
│  audio.ts    WebAudio synth  │  │            (seed, flow,      │
│  particles.ts flow-advected  │  │            silt, difficulty) │
│              motes           │  │                              │
└──────────────────────────────┘  └──────────────────────────────┘
```

- **core** owns *all* simulation state. It never touches `window`, `document` or canvas, so it can be tested, embedded, or driven by a bot.
- **web** is the full presentation shell: renderer, fixed-timestep loop, input mapping, WebAudio cues, readability aids. It imports core and adds nothing to it.
- **plugin** is a thin adapter implementing a tiny host contract (`mount(canvasEl)`, `onInput(event)`, `tick(dt)`, `dispose()`) plus a Vite plugin entry and a headless adapter.

## Turn it into a plugin

Any host that can supply a canvas, an animation loop, and key/pointer events can mount ReefRunner. Step by step:

1. **Install / link the package.** The plugin package is `@reefrunner/plugin` (`packages/plugin`), with `@reefrunner/core` as its only dependency. In a monorepo, add it to your workspaces; elsewhere, `npm pack` it and install the tarball.

2. **Declare your config.** The host contract is described by `packages/plugin/manifest.json`:

   ```json
   {
     "config": {
       "seed":         { "type": "string", "default": "reef-1" },
       "flowStrength": { "type": "number", "default": 1.0 },
       "siltRate":     { "type": "number", "default": 1.0 },
       "difficulty":   { "type": "number", "default": 1.0 }
     }
   }
   ```

   Map your host's config UI to these four keys. Invalid values throw loudly at construction time.

3. **Create the plugin and mount it on a canvas:**

   ```ts
   import { createReefRunnerPlugin } from '@reefrunner/plugin';

   const canvas = document.createElement('canvas');
   document.body.appendChild(canvas);

   const reef = createReefRunnerPlugin({
     seed: 'reef-7',
     flowStrength: 1.2,
     siltRate: 0.8,
     difficulty: 1.0,
   });
   reef.mount(canvas); // throws loudly if canvas is missing or has no 2D context
   ```

4. **Drive it from your loop.** Call `tick(dt)` with real elapsed seconds; the plugin runs as many fixed steps as the accumulator allows (capped at 4 per tick to avoid spiral-of-death) and renders once:

   ```ts
   let last = performance.now();
   function frame(now: number) {
     reef.tick((now - last) / 1000);
     last = now;
     requestAnimationFrame(frame);
   }
   requestAnimationFrame(frame);
   ```

5. **Forward input events.** Keyboard events are normalized to verbs (`up`/`down`/`jump`/`dash`); pointer events map to jump. The first human input takes control from the built-in pilot policy:

   ```ts
   window.addEventListener('keydown', (e) =>
     reef.onInput({ type: 'keydown', key: e.key, code: e.code, repeat: e.repeat }));
   window.addEventListener('keyup', (e) =>
     reef.onInput({ type: 'keyup', key: e.key, code: e.code }));
   canvas.addEventListener('pointerdown', () =>
     reef.onInput({ type: 'pointerdown' }));
   ```

6. **Dispose when done.** `reef.dispose()` detaches everything and is idempotent; `mount`/`tick` after dispose throw loudly.

### Headless (no canvas)

For CI, bots, or any host that wants the simulation without a renderer:

```ts
import { createHeadlessAdapter } from '@reefrunner/plugin';

const bot = createHeadlessAdapter({ seed: 'reef-7' });
for (let i = 0; i < 600; i++) bot.tick(1 / 60); // pilot policy drives it
const snap = bot.worldRef.runner.snapshot();
bot.dispose();
```

### As a Vite dev-page plugin

Any Vite app can inject the runner into its dev page with zero build config in the host:

```ts
// vite.config.ts of the host app
import { defineConfig } from 'vite';
import { reefRunnerPlugin } from '@reefrunner/plugin/vite';

export default defineConfig({
  plugins: [reefRunnerPlugin({ seed: 'reef-7', flowStrength: 1.2 })],
});
```

`reefRunnerPlugin()` injects a `<canvas id="reef-runner">` plus a boot script via `transformIndexHtml`, and serves the plugin bundle and boot script from its dev-server middleware (`configureServer`) — the host page needs no bundler config and no imports of ReefRunner code.

## Zero-asset presentation

The game ships no binary assets — no sprites, no textures, no audio files. Everything on screen and in your ears is synthesised at runtime:

- **Drifting particle layer** (`packages/web/src/particles.ts`): ambient plankton/marine-snow motes advected by the live flow field, seeded per level so the drift is deterministic.
- **Door-reveal shimmer**: hidden doors fire a burst of expanding glints (pure math) when the current scours them open.
- **WebAudio cues** (`packages/web/src/audio.ts`): swim bubbles (rising sine blub), door chimes (two-partial bell) and reroute sweeps (low descending tone + noise tail) — all oscillator-synthesised, and a silent no-op when WebAudio is unavailable.
- **Screen shake**: a light, bounded, exponentially-decaying jitter when a corridor branch closes behind you.

The only binaries in the repo are the three generated screenshots in `docs/` (`npm run screenshots` regenerates them).

## Tests

`npm test` runs the full vitest suite (165 tests) across all three packages:

- **core** — determinism (bitwise, across twin worlds), divergence bounds, silt scour/reveal/re-bury, corridor rerouting + reachable-exit invariant over 20 seeds, runner physics (no-NaN, termination-or-survival over 20 seeds), 30 s replay byte-stability, golden-file level tests, sim invariants over 20 seeds, mechanic-liveness thresholds, and a 2x2 balance sweep end to end.
- **web** — input mapping, fixed-timestep loop interpolation, and presentation (particles/audio/shake) behaviour.
- **plugin** — exported API shape, loud mount failures, and the built bundle stepping headlessly in Node.