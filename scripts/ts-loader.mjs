/**
 * Shared Node 22 module loader hook for running TypeScript sources under
 * `node --experimental-strip-types` without bundling.
 *
 * Resolves extensionless relative `.ts` / `index.ts` imports and `.json`
 * imports without explicit import attributes.
 */
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let registered = false;

export function registerTsHooks() {
  if (registered) {
    return;
  }
  registered = true;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL &&
        !/\.[a-z0-9]+$/i.test(specifier)
      ) {
        const parentDir = dirname(fileURLToPath(context.parentURL));
        const tsCandidate = resolve(parentDir, `${specifier}.ts`);
        if (existsSync(tsCandidate)) {
          return nextResolve(pathToFileURL(tsCandidate).href, context);
        }
        const indexTsCandidate = resolve(parentDir, specifier, "index.ts");
        if (existsSync(indexTsCandidate)) {
          return nextResolve(pathToFileURL(indexTsCandidate).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith("file://") && url.endsWith(".json")) {
        const jsonText = readFileSync(fileURLToPath(url), "utf8");
        return {
          format: "module",
          source: `export default ${jsonText};`,
          shortCircuit: true
        };
      }
      return nextLoad(url, context);
    }
  });
}
