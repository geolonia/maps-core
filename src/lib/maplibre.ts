import * as namespace from "maplibre-gl";

/**
 * MapLibre GL JS の値（`Map`、`Marker`、`Popup` など）をまとめたオブジェクトです。
 *
 * MapLibre 6 は ESM で名前付き export を提供するので、名前空間がそのままこのオブジェクトになります。
 * MapLibre 5 の配布物は UMD で、バンドラを通さずに native ESM で読み込むと、名前付き export が無く、
 * `default` に全体が入ります。その場合は `default` を使います（バンドラを通すときは、どちらでも同じ値になります）。
 */
const maplibregl = ((namespace as { default?: typeof namespace }).default ??
  namespace) as typeof namespace;

export default maplibregl;
