// Bundle the BUILT dist with webpack 5, the way a downstream app does.
//
// webpack treats a reference to a missing export of an ES module (`.mjs`, such as
// maplibre-gl v6) as an error, while tsup, Vite and esbuild resolve it to
// `undefined`. So a build that passes here in CI can still fail for users (#208).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import webpack from "webpack";

const root = fileURLToPath(new URL("..", import.meta.url));
const workDir = mkdtempSync(join(tmpdir(), "maps-core-webpack-"));
const entry = join(workDir, "entry.mjs");
writeFileSync(
  entry,
  [
    `import * as core from ${JSON.stringify(join(root, "dist/npm/index.js"))};`,
    // GeoloniaMap extends the MapLibre Map class, so this also proves that maps-core
    // picked the real MapLibre namespace out of the webpack module.
    `if (typeof core.GeoloniaMap !== "function" || typeof core.GeoloniaMap.prototype.getStyle !== "function") {`,
    `  throw new Error("GeoloniaMap is not a MapLibre Map subclass in the webpack bundle");`,
    `}`,
    "",
  ].join("\n"),
);

try {
  const compiler = webpack({
    mode: "production",
    entry,
    context: root,
    // run the bundle in Node below; maplibre-gl loads in Node without a DOM
    target: "node",
    output: { path: join(workDir, "out"), filename: "bundle.cjs" },
    // maps-core does not bundle maplibre-gl; resolve it from this repo like an app would
    resolve: { modules: [join(root, "node_modules")] },
    performance: { hints: false },
  });
  const stats = await new Promise((resolve, reject) => {
    compiler.run((err, result) => (err ? reject(err) : resolve(result)));
  });
  await new Promise((resolve) => compiler.close(resolve));
  if (stats.hasErrors()) {
    console.error("✗ webpack failed to bundle dist/npm:");
    for (const error of stats.toJson({ all: false, errors: true }).errors) {
      console.error(error.message);
    }
    process.exitCode = 1;
  } else {
    execFileSync(process.execPath, [join(workDir, "out", "bundle.cjs")], {
      stdio: "pipe",
    });
    console.log("✓ webpack bundles dist/npm, and the bundle runs");
  }
} catch (error) {
  // the minified source line in the stack is long, so print only the message lines
  const stderr = String(error.stderr ?? error.message);
  const message = stderr.split("\n").filter((line) => line.length < 300).join("\n");
  console.error(`✗ webpack could not bundle dist/npm, or the bundle threw when run:\n${message}`);
  process.exitCode = 1;
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
