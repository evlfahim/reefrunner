# ReefRunner

> An endless reef runner where the water itself is the mechanic: a live, divergence-free current field shoves you off line, scours silt off hidden coral doors, and reroutes the corridor ahead — so you read the flow instead of just tapping at the right time.

Task: ReefRunner: browser runner where reef currents reveal hidden doors and reroute the path; better than generic runners by making water flow the mechanic #game #web _(idea from Jarvis)_

## Why it is better than what exists
- generic endless runners (Temple Run / Subway Surfers clones) where lanes are fixed and water is only a texture
- canvas game demos with no deterministic core, so bugs can't be reproduced or regression-tested
- flow-field toys that look pretty but have no gameplay coupling (no doors, no path consequences)
- the scraped GitHub neighbours (unrelated MediaWiki upload script) which offer no reusable game logic at all
- runner clones that need a server or paid services to share seeds — ReefRunner seeds are pure data and replay offline

## Features
- Seeded, deterministic flow field: curl-noise + drifting eddies, sampled identically in browser and Node
- Current-as-force: advection, drag and updrafts push the runner; swimming *with* the current builds a Surge meter, fighting it drains it
- Silt/visibility field: hidden doors are invisible until local flow scours silt below a threshold, then shimmer open
- Path rerouting: opened doors rewire a corridor graph mid-run, so the branch you were heading for can close behind you
- Readability tools: flow-arrow overlay (F), slow-mo current reading (hold Shift), and a 3-beat 'current is turning' telegraph
- Headless simulation harness: run 60s of a seed in Node and print metrics (doors found, reroutes, deaths, Surge uptime)
- Input+seed replay recorder with byte-stable replay verification — every bug is reproducible from a 200-char string
- Level generator with a difficulty curve, exported as JSON and golden-file tested
- Balance sweep CLI: grid-search flow strength / silt rate / door spacing and emit a metrics CSV
- Zero-asset presentation: Canvas2D particles, WebAudio-synthesised bubbles and door chimes, no downloads
- DOM-free core package so the whole game can be embedded, tested, or driven by a bot

## Stack
TypeScript + Node 20, Vite + Canvas2D for the web shell, vitest for tests, zero runtime dependencies in the core package; WebAudio for sound; everything runs locally with `npm test` / `npm run dev`.

## Becoming a plugin
The game is split so the mechanic is host-agnostic. `packages/core` exports pure functions and a `ReefWorld` class (no DOM, no window, no canvas) with a fixed-timestep `step(dt, input)` and a serialisable `snapshot()`. `packages/plugin` is a thin adapter that implements a tiny host contract — `mount(canvasEl)`, `onInput(event)`, `tick(dt)`, `dispose()` — plus a `manifest.json` declaring seed, flowStrength, siltRate and difficulty overrides as config. Any host that can supply a canvas, an rAF loop and key/pointer events can mount ReefRunner; the same adapter is also shipped as a Vite plugin (`reefRunnerPlugin()`) that injects the runner into a dev page, and a headless adapter lets CI or a bot drive the world with no renderer at all.

## Steps
- [x] 1. Fix eslint.config.js: revert `tseslint.defineConfig` back to `tseslint.config`, add `'@typescript-eslint/no-deprecated': 'off'` to rules, then confirm `npm run lint` exits 0 with zero errors.
- [x] 2. After lint passes, run `npm test` to confirm the 2 placeholder tests still pass, then run `npx tsc -b` to confirm type-checking is still green, then verify `npm run build` succeeds — all three commands must exit 0 before marking step 1 done.
- [x] 3. Implement seeded math in core: mulberry32 RNG, vec2 helpers, hash-to-seed from a string; unit-test determinism across 1000 draws and identical results in two worlds built from the same seed.
- [x] 4. Implement the flow field: `sampleFlow(x, y, t)` from curl noise plus a drifting eddy layer; test that numerically computed divergence stays under epsilon and that sampling is order-independent.
- [x] 5. Implement the silt/visibility field: silt density advected and scoured by flow, `isDoorRevealed(door, silt)`; test that a door hidden at t=0 becomes revealed after N simulated seconds under a known seed.
- [x] 6. Implement the corridor graph and rerouting rules (doors as edges, branch open/close on scour); test with BFS that every generated seed keeps at least one reachable exit path at all sampled times.
- [x] 7. Implement runner physics: advection from the flow field, drag, jump/dash, coral collision, Surge meter gain/loss; test that a no-input runner never produces NaN and always terminates or survives a fixed horizon.
- [x] 8. Implement the deterministic replay recorder (seed + timestamped input log) and a `replay()` verifier; test that recording then replaying a 30s run reproduces the final snapshot hash exactly.
- [x] 9. Implement the level generator with a difficulty curve and export it as JSON; add a `npm run gen -- --seed 7` script and golden-file test the output so generator changes are visible in diffs.
- [x] 10. Build the headless sim harness: `npm run sim -- --seed 7 --seconds 60` prints doors found, reroutes, deaths and Surge uptime; add a test asserting the invariant checks (no NaN, no stuck-in-wall, bounded flow) pass for 20 seeds.
- [x] 11. Add the balance sweep CLI: grid-search flowStrength x siltRate x doorSpacing, write `metrics.csv`, and test it on a 2x2 grid so the sweep is proven to run end to end.
- [x] 12. Fix the remaining test failure in `packages/web/test/loop.test.ts`: change the 'passes the leftover fraction as interpolation alpha' test so that after `advance(0.5 + FIXED_DT/2)` (alpha ≈ 0.5), it calls `advance(FIXED_DT/2)` to land exactly on a step boundary (alpha ≈ 0), then assert both alphas; run `npm test` in packages/web and confirm all tests pass.
- [x] 13. Run `npm run build` in the web package and confirm it exits 0 with no errors; then run `npm run smoke` (the Playwright-free smoke check) and confirm the bundle loads without runtime errors; fix any build or smoke failures.
- [x] 14. Run `npm run lint` and `npx tsc -b` across the full repo to confirm zero lint errors and zero type errors; fix any remaining issues so all three commands (`npm run lint`, `npx tsc -b`, `npm run build`) exit 0.
- [x] 15. Fix the headless Chromium screenshot script to suppress the infobar/permission-prompt UI: add `--disable-infobars`, `--disable-features=TranslateUI`, `--disable-component-update`, and `--window-size=1280,720` flags to the Chromium launch args in `packages/web/scripts/screenshots.ts`, then re-run `npm run screenshots` and confirm the 3 PNGs in `docs/` show clean canvas content with no colored bars at the top.
- [x] 16. Verify the three readability aids work correctly end-to-end: run the built app with `npm run dev`, confirm F toggles the flow-arrow overlay on/off, Shift triggers slow-mo (visual vignette + label) and still allows dash, and the pre-reroute telegraph pulse (3-beat ring) appears near door reveal/close thresholds; then re-run `npm run screenshots` with `?shotAids=arrows,slo-mo,telegraph` query params to capture one screenshot per aid and confirm all three `docs/` PNGs visually differ and show the expected overlay.
- [x] 17. Run `npm run lint`, `npx tsc -b`, `npm run build`, and `npm test` across the full repo to confirm zero errors after all step-15 changes; fix any remaining lint or type issues, then mark step 15 done in SENTRY-PLAN.md and commit.
- [x] 18. Add zero-asset presentation: drifting particle layer, door-reveal shimmer, WebAudio-synthesised bubble and chime cues, light screen shake on reroute; confirm no binary assets exist via `git ls-files | grep -E '\.(png|mp3|ogg)$'` returning empty.
- [x] 19. 19a. Implement `packages/plugin/src/index.ts`: write the `ReefRunnerPlugin` class with `mount(canvasEl)`, `onInput(event)`, `tick(dt)`, `dispose()` methods, the `createReefRunnerPlugin(config)` factory function, and a `createHeadlessAdapter()` that drives the world without a canvas; update `packages/plugin/tsconfig.json` to include DOM lib; verify with `npx tsc -b packages/plugin` exiting 0.
- [x] 20. 19b. Implement `packages/plugin/src/vite.ts`: write `reefRunnerPlugin()` returning a Vite `Plugin` object that injects the runner into a dev page via `transformIndexHtml` and `configureServer` middleware; update `packages/plugin/package.json` exports to point `./vite` to the built file; verify with `npx tsc -b packages/plugin` exiting 0.
- [x] 21. 19c. Add `"build:plugin": "tsc -b"` to `packages/plugin/package.json` scripts and add `"build:plugin": "npm run build:plugin -w packages/plugin"` to root `package.json` scripts; run `npm run build:plugin` and confirm it exits 0 with emitted JS files in `packages/plugin/dist/`.
- [x] 22. Test the plugin surface: assert the exported API shape, that mounting without a canvas fails loudly, and that the built bundle can be loaded and stepped headlessly in Node.
- [x] 23. Write the README: how to run (`npm install && npm test && npm run dev`), controls, the flow/silt/door mechanic explained, architecture diagram of core vs web vs plugin, and a step-by-step 'turn it into a plugin' section; verify it is complete with `tail -n 20 README.md`.
- [x] 24. Rescale the flow field so it is alive inside the playable band: normalize the curl-noise amplitude against `flowStrength`, place drifting eddies within y ∈ [-250, 250] instead of y ≈ -800, and add a test asserting median |v| along the runner's corridor exceeds a threshold (e.g. ≥ 20% of runner speed).
- [x] 25. Fix the silt↔flow coupling so scour actually happens: use a normalized flow magnitude (or raise `scourRate`) so a door in fast water reveals in seconds, and assert in `sim.test.ts` that doors found > 0 for the default seeds over 60s.
- [x] 26. Add an end-to-end 'mechanic is alive' integration test across ~20 generated seeds asserting doors revealed, reroutes occurred, and Surge uptime is non-trivial — so isolated unit tests can no longer mask a dead field.
- [ ] 27. Re-run `npm run sweep` over flowStrength × siltRate × doorSpacing against those new metrics, commit the tuned defaults, and record the resulting flow-speed/doors-found numbers in the README so the mechanic's liveness is documented and verifiable.
