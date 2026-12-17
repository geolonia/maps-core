import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const pkg = JSON.parse(readFileSync("./package.json", "utf8"));
const maplibreVersion: string = JSON.parse(
  readFileSync("./node_modules/maplibre-gl/package.json", "utf8"),
).version;

export default defineConfig({
  define: {
    __PACKAGE_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/helpers/stub-object-url.ts"],
    typecheck: {
      // MapLibre 5 の型では src が型検査を通らない（互換確認の実行は型検査をしない）
      enabled: !maplibreVersion.startsWith("5."),
      include: ["test/**/*.test-d.ts"],
      tsconfig: "./tsconfig.typecheck.json",
    },
  },
});
