/**
 * Resolve hook: map `./foo.js` specifiers coming from .ts files to `./foo.ts`
 * so Node's type-stripping loader can execute the core sources directly.
 *
 * The loader hooks are untyped in this project's TS setup, so the small
 * structural types below describe just the surface we use.
 */

interface ResolveContext {
  parentURL?: string;
}

interface ResolveResult {
  url: string;
  shortCircuit?: boolean;
}

type NextResolve = (specifier: string, context: ResolveContext) => Promise<ResolveResult>;

const TS_JS = /\.js$/;

export async function resolve(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolve,
): Promise<ResolveResult> {
  if (TS_JS.test(specifier) && (context.parentURL ?? '').endsWith('.ts')) {
    try {
      return await nextResolve(specifier.replace(/\.js$/, '.ts'), context);
    } catch {
      // Fall through to default resolution (e.g. node_modules packages).
    }
  }
  return await nextResolve(specifier, context);
}