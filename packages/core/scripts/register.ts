/**
 * Loader for the `npm run gen` CLI: rewrites `.js` import specifiers to
 * `.ts` so Node's type-stripping loader can run the TypeScript sources
 * directly (no build step needed).
 */

import { register } from 'node:module';

register(new URL('./ts-js-loader.ts', import.meta.url));