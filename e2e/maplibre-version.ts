import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 今、node_modules に入っている MapLibre GL JS のメジャー版です。
 * CI では v6（既定）と v5 の両方で e2e を回し、v5 で成り立たないテストをこの値でスキップします。
 */
export const maplibreMajor: number = Number(
  JSON.parse(
    readFileSync(
      join(process.cwd(), "node_modules/maplibre-gl/package.json"),
      "utf8",
    ),
  ).version.split(".")[0],
);
