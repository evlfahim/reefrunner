/**
 * Loader registration for the `npm run smoke` CLI (see ts-js-loader.ts).
 */

import { register } from 'node:module';

register(new URL('./ts-js-loader.ts', import.meta.url));