/**
 * @reefrunner/plugin — thin host adapter.
 *
 * Step 14 fleshes this out into `createReefRunnerPlugin(config)` with the
 * host contract (mount/onInput/tick/dispose). For now it re-exports the
 * core surface so the package builds and links cleanly.
 */

export { coreInfo, CORE_VERSION, FIXED_DT } from '@reefrunner/core';