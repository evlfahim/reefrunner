/**
 * `@reefrunner/plugin/vite` — a Vite plugin that injects ReefRunner into a
 * dev page.
 *
 * Usage (vite.config.ts of any host app):
 *
 *   import { defineConfig } from 'vite';
 *   import { reefRunnerPlugin } from '@reefrunner/plugin/vite';
 *
 *   export default defineConfig({
 *     plugins: [reefRunnerPlugin({ seed: 'reef-7', flowStrength: 1.2 })],
 *   });
 *
 * What it does:
 *  - `transformIndexHtml` injects a `<canvas id="reef-runner">` plus a
 *    module script that boots the runner from the plugin's own dist bundle;
 *  - `configureServer` serves the plugin bundle at `/__reef-runner/plugin.js`
 *    and the boot script at `/__reef-runner/boot.js`, so the dev page needs
 *    no build step and no bundler config in the host.
 *
 * The plugin is a plain object implementing Vite's `Plugin` interface; it
 * has no runtime dependency on Vite itself (types only), so the package
 * stays zero-runtime-dependency apart from `@reefrunner/core`.
 */

import type { Plugin, PluginOption, ViteDevServer, Connect } from 'vite';

/** Options for `reefRunnerPlugin()`. */
export interface ReefRunnerViteOptions {
  /** Seed for the level generator. Default `'reef-1'`. */
  seed?: string;
  /** Curl-noise strength multiplier. Default 1.0. */
  flowStrength?: number;
  /** Silt scoured per unit of flow speed per second. Default 1.0. */
  siltRate?: number;
  /** Difficulty curve multiplier. Default 1.0. */
  difficulty?: number;
  /** Canvas element id injected into the page. Default `'reef-runner'`. */
  canvasId?: string;
  /** URL prefix the dev middleware serves the bundle under. Default `'/__reef-runner'`. */
  basePath?: string;
}

/** URL path of the injected boot script (relative to the dev server root). */
export const REEF_BOOT_PATH = '/__reef-runner/boot.js';

/**
 * The boot script served at `REEF_BOOT_PATH`. It is intentionally plain
 * ES-module JavaScript (no imports of host code): it fetches the plugin
 * bundle from the same dev-server prefix and drives the world with rAF.
 */
export function reefBootScript(): string {
  return `// ReefRunner dev boot script (injected by reefRunnerPlugin()).
const canvas = document.getElementById('reef-runner');
if (!canvas) {
  console.error('[reef-runner] canvas #reef-runner not found in the page');
} else {
  import('/__reef-runner/plugin.js').then(({ createReefRunnerPlugin }) => {
    const plugin = createReefRunnerPlugin({
      seed: '__REEF_SEED__',
      flowStrength: __REEF_FLOW__,
      siltRate: __REEF_SILT__,
      difficulty: __REEF_DIFFICULTY__,
      canvas,
    });
    canvas.addEventListener('keydown', (e) => plugin.onInput({ type: e.type, key: e.key, code: e.code, repeat: e.repeat }));
    canvas.addEventListener('keyup', (e) => plugin.onInput({ type: e.type, key: e.key, code: e.code }));
    canvas.addEventListener('pointerdown', () => plugin.onInput({ type: 'pointerdown' }));
    canvas.addEventListener('pointerup', () => plugin.onInput({ type: 'pointerup' }));
    canvas.tabIndex = 0;
    canvas.focus();
    let last = performance.now();
    const frame = (now) => {
      plugin.tick((now - last) / 1000);
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }).catch((err) => console.error('[reef-runner] failed to boot', err));
}
`;
}

/** Minimal middleware shape (structurally compatible with Vite's Connect). */
type Middleware = (req: { url?: string }, res: {
  setHeader(name: string, value: string): void;
  end(body: string): void;
}) => void;

/**
 * Create the ReefRunner Vite plugin.
 *
 * Returns a Vite `Plugin` object with `transformIndexHtml` (injects the
 * canvas + boot script into every HTML page) and `configureServer`
 * (serves the plugin bundle and boot script from the dev server).
 */
export function reefRunnerPlugin(options: ReefRunnerViteOptions = {}): Plugin {
  const seed = options.seed ?? 'reef-1';
  const flowStrength = options.flowStrength ?? 1.0;
  const siltRate = options.siltRate ?? 1.0;
  const difficulty = options.difficulty ?? 1.0;
  const canvasId = options.canvasId ?? 'reef-runner';
  const basePath = options.basePath ?? '/__reef-runner';

  if (typeof seed !== 'string' || seed.length === 0) {
    throw new Error('reefRunnerPlugin: seed must be a non-empty string');
  }
  for (const [name, value] of [
    ['flowStrength', flowStrength],
    ['siltRate', siltRate],
    ['difficulty', difficulty],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`reefRunnerPlugin: ${name} must be > 0, got ${String(value)}`);
    }
  }

  const bootScript = reefBootScript()
    .replaceAll('__REEF_SEED__', seed)
    .replaceAll('__REEF_FLOW__', String(flowStrength))
    .replaceAll('__REEF_SILT__', String(siltRate))
    .replaceAll('__REEF_DIFFICULTY__', String(difficulty));

  // The plugin bundle is served from the package's own dist directory.
  // We resolve it lazily inside configureServer so the module can be
  // imported in environments without the built bundle present.
  const pluginBundlePath = `${basePath}/plugin.js`;

  return {
    name: 'reef-runner',

    transformIndexHtml() {
      return [
        {
          tag: 'canvas',
          attrs: {
            id: canvasId,
            width: '800',
            height: '600',
            style: 'display:block;margin:24px auto;background:#020e18;border-radius:8px;outline:none;',
          },
          injectTo: 'body',
        },
        {
          tag: 'script',
          attrs: { type: 'module', src: REEF_BOOT_PATH },
          injectTo: 'body',
        },
      ];
    },

    configureServer(server: ViteDevServer) {
      const middlewares = server.middlewares as unknown as Connect.Server;

      const send = (
        req: { url?: string },
        res: { setHeader(name: string, value: string): void; end(body: string): void },
        body: string,
        type: string,
      ): void => {
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'no-store');
        res.end(body);
      };

      // Serve the boot script with the resolved config baked in.
      middlewares.use(basePath, (req, res, next) => {
        const url = req.url ?? '';
        if (url === '/boot.js' || url === '/boot.js?') {
          send(req, res, bootScript, 'text/javascript; charset=utf-8');
          return;
        }
        if (url === '/plugin.js' || url === '/plugin.js?') {
          // The plugin bundle lives in this package's dist directory.
          // Resolve it relative to this module's own location.
          try {
            const { readFileSync } = require('node:fs') as typeof import('node:fs');
            const { fileURLToPath } = require('node:url') as typeof import('node:url');
            const { dirname, join } = require('node:path') as typeof import('node:path');
            const here = dirname(fileURLToPath(import.meta.url));
            const bundle = readFileSync(join(here, 'index.js'), 'utf-8');
            send(req, res, bundle, 'text/javascript; charset=utf-8');
          } catch (err) {
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
            res.end(
              `console.error('[reef-runner] failed to load plugin bundle: ${String(err)}');`,
            );
          }
          return;
        }
        next();
      });

      server.config.logger.info(
        `[reef-runner] dev injection active at ${basePath} (seed=${seed})`,
      );
    },
  };
}

/** Convenience: the plugin as a `PluginOption` (what `plugins: [...]` accepts). */
export function reefRunnerPluginOption(options: ReefRunnerViteOptions = {}): PluginOption {
  return reefRunnerPlugin(options);
}