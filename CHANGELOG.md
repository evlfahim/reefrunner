# Changelog

All notable changes to ReefRunner are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [SemVer](https://semver.org/).

## [0.1.0] - 2026-12-07

First release: a complete, deterministic, flow-driven endless runner with a
DOM-free core, a Vite/Canvas2D web shell, and a host-agnostic plugin adapter.

### Added

#### Core simulation (`packages/core`, zero runtime dependencies, DOM-free)
- Seeded, deterministic math: mulberry32 RNG, hash-to-seed from strings, Vec2 helpers.
- Divergence-free flow field: curl of a drifting two-octave value-noise potential plus a drifting rotational-eddy layer; pure `sampleFlow(x, y, t)`, identical in Node and browser.
- Current-as-force runner physics: advection, drag, jump/dash, coral collision, and a Surge meter (gain by swimming with the current, drain by fighting it; Surge pays for coral hits).
- Silt / visibility field: silt advected and scoured by local flow; hidden coral doors reveal below a silt threshold and can re-bury.
- Corridor graph with mid-run rerouting: opened doors rewire the path, branches close behind you (latched, no flapping), and a permanent main channel guarantees a reachable exit (BFS-tested over 20 seeds).
- Difficulty-curved level generator exported as JSON, golden-file tested.
- Deterministic replay recorder: seed + timestamped input log, byte-stable `replay()` verifier (~200-char repro strings).
- Headless sim harness with metrics (doors found, reroutes, deaths, Surge uptime) and invariant checks (no NaN, no stuck-in-wall, bounded flow).
- Balance sweep CLI: grid-search flowStrength × siltRate × doorSpacing → metrics CSV; sweep-tuned defaults centred on flowStrength 1.2.

#### Web shell (`packages/web`, Vite + Canvas2D)
- Fixed-timestep loop with interpolation alpha, key/pointer input mapping.
- Zero-asset presentation: flow-advected particle motes, door-reveal shimmer, WebAudio-synthesised bubbles/chimes/reroute sweeps, bounded screen shake on reroute.
- Readability aids (pure presentation, replays stay byte-stable): flow-arrow overlay (`F`), slow-mo current reading (hold `Shift`), pre-reroute 3-beat telegraph pulse (`V`).
- Build-free smoke check and headless-Chromium screenshot script.

#### Plugin adapter (`packages/plugin`)
- `ReefRunnerPlugin` host contract: `mount(canvasEl)`, `onInput(event)`, `tick(dt)`, `dispose()`; `createReefRunnerPlugin(config)` factory.
- `createHeadlessAdapter()` — drive the world with no renderer (CI, bots).
- `reefRunnerPlugin()` Vite plugin — injects the runner into any dev page via `transformIndexHtml` + dev-server middleware.
- `manifest.json` declaring host config: `seed`, `flowStrength`, `siltRate`, `difficulty`.

#### Quality & tooling
- 165 vitest tests across all packages: bitwise determinism, divergence bounds, reachable-exit invariants, replay hash stability, golden levels, mechanic-liveness thresholds, sweep end-to-end.
- CLIs: `npm run gen`, `npm run sim`, `npm run sweep`, `npm run smoke`, `npm run screenshots`.
- ESLint + TypeScript project references, all green.

[0.1.0]: https://github.com/reefrunner/reefrunner/releases/tag/v0.1.0