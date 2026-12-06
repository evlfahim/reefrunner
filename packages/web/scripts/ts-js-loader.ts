/**
 * Loader for the `npm run smoke` CLI: rewrites `.js` import specifiers to
 * `.ts` so Node's type-stripping loader can run the TypeScript sources
 * directly (no build step needed). Shared with the core package's scripts.
 */

export { resolve } from '../../core/scripts/ts-js-loader.js';