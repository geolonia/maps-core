import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const pkg = JSON.parse(readFileSync("./package.json", "utf8"));
const maplibreVersion: string = JSON.parse(
  readFileSync("./node_modules/maplibre-gl/package.json", "utf8"),
).version;

export default defineConfig({
  root: "example",
  // maplibre-gl v6 は worker を `import.meta.url` 基準の実URLとして読みます。
  // 事前バンドルすると worker の兄弟ファイルが `.vite/deps/` に来ないため除外します。
  // v5 の配布物は UMD なので、除外すると export が空になります（e2e を v5 で動かすときは事前バンドルする）。
  optimizeDeps: {
    exclude: maplibreVersion.startsWith("5.") ? [] : ["maplibre-gl"],
  },
  server: {
    port: 5174,
  },
  define: {
    global: "globalThis",
    __PACKAGE_VERSION__: JSON.stringify(pkg.version),
  },
});
