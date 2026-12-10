import * as namespace from "maplibre-gl";

type MaplibreNamespace = typeof namespace;

/**
 * 名前空間に `default` があればそれを、無ければ名前空間そのものを返します。
 *
 * `namespace.default` と直接書くと、webpack はそれを `maplibre-gl` の `default` export の参照と解析します。
 * MapLibre 6 の配布物（`.mjs`）には `default` export が無いので、webpack はビルドをエラーで止めます（#208）。
 * 名前空間オブジェクトを引数として受け取ってから読めば、webpack は export の参照として扱いません。
 */
function pickDefault(
  ns: MaplibreNamespace & { default?: MaplibreNamespace },
): MaplibreNamespace {
  return ns.default ?? ns;
}

/**
 * MapLibre GL JS の値（`Map`、`Marker`、`Popup` など）をまとめたオブジェクトです。
 *
 * MapLibre 6 は ESM で名前付き export を提供するので、名前空間がそのままこのオブジェクトになります。
 * MapLibre 5 の配布物は UMD で、バンドラを通さずに native ESM で読み込むと、名前付き export が無く、
 * `default` に全体が入ります。その場合は `default` を使います（バンドラを通すときは、どちらでも同じ値になります）。
 */
const maplibregl = pickDefault(namespace);

export default maplibregl;
