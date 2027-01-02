import bbox from "@turf/bbox";
import turfCenter from "@turf/center";
import type {
  ExpressionSpecification,
  FitBoundsOptions,
  GeoJSONSource,
  MapLayerEventType,
  MapLayerMouseEvent,
  Map as MaplibreMap,
} from "maplibre-gl";
import type {
  ChoroplethOptions,
  CircleOptions,
  ExtrusionOptions,
  HeatmapOptions,
} from "../types";
import {
  choroplethColor,
  circleColor,
  circleRadius,
  extrusionColor,
  extrusionHeight,
  heatmapColor,
  heatmapWeight,
  normalizeChoropleth,
  normalizeExtrusion,
  normalizeHeatmap,
} from "./data-driven";
import maplibregl from "./maplibre";
import { isURL, sanitizeDescription } from "./util";

type FeatureCollection = GeoJSON.FeatureCollection;

const textColor = "#000000";
const textHaloColor = "#FFFFFF";
const backgroundColor = "rgba(255, 0, 0, 0.4)";
const strokeColor = "#FFFFFF";

const polygonFillColor: ExpressionSpecification = [
  "string",
  ["get", "fill"],
  backgroundColor,
];
const pointRadius: ExpressionSpecification = [
  "case",
  ["==", "small", ["get", "marker-size"]],
  7,
  ["==", "large", ["get", "marker-size"]],
  13,
  9,
];
const pointColor: ExpressionSpecification = [
  "string",
  ["get", "marker-color"],
  backgroundColor,
];

const template: FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};

/**
 * {@link SimpleStyle} の挙動を制御するオプションです。
 */
interface SimpleStyleOptions {
  /** ソースおよびレイヤーの ID の接頭辞です。既定値は `"geolonia-simple-style"` です。 */
  id: string;
  /** ポイントをクラスタリングするかどうかです。既定値は `true` です。 */
  cluster: boolean;
  /** クラスターの円の色です。CSS カラー文字列で指定します。既定値は `"#ff0000"` です。 */
  clusterColor: string;
  /**
   * ポリゴンをプロパティの値で塗り分けます（コロプレス）。プロパティ名、または
   * {@link ChoroplethOptions} を指定します。地物の `fill` より優先します。
   */
  choropleth?: string | ChoroplethOptions;
  /**
   * ポイントをヒートマップで描きます。`true` で重みなし、プロパティ名でその値を重みにします。
   * 指定するとクラスタリングとポイントのマーカーは表示しません。既定値は `false` です。
   */
  heatmap?: boolean | string | HeatmapOptions;
  /**
   * ポイントの円の大きさと色をプロパティの値で変えます。指定するとクラスタリングは行わず、
   * `marker-symbol` を持つポイントも円で描きます。地物の `marker-color` より優先します。
   */
  circle?: CircleOptions;
  /**
   * ポリゴンをプロパティの値に応じた高さで立体的に描きます。プロパティ名、または
   * {@link ExtrusionOptions} を指定します。地物の `fill` と `choropleth` より優先します。
   */
  extrusion?: string | ExtrusionOptions;
  /** 上記以外の任意のオプションです。 */
  [key: string]: unknown;
}

/**
 * simplestyle 仕様の GeoJSON を地図に表示するヘルパークラスです。
 *
 * ポリゴン、ライン、ポイントの各ジオメトリをそれぞれに適したレイヤーで描画し、
 * `fill`、`stroke`、`marker-color`、`marker-size`、`title`、`description` などの
 * simplestyle プロパティを解釈してスタイルへ反映します。ポイントについてはクラスタリング表示に対応します。
 * ポリゴン、ライン、ポイントの各ジオメトリレイヤー上でクリックすると、`description` プロパティを持つ
 * フィーチャーについてポップアップを表示します（ラベル用のシンボルレイヤーにはポップアップを登録しません）。
 *
 * GeoJSON は {@link FeatureCollection} を直接渡すほか、GeoJSON を返す URL 文字列を渡して非同期に取得させることもできます。
 * `addTo`、`updateData`、`fitBounds`、`remove` は `this` を返すため、メソッドチェーンで記述できます。
 *
 * @example
 * ```typescript
 * new SimpleStyle(geojson).addTo(map);
 * ```
 */
export class SimpleStyle {
  public _loadingPromise: Promise<unknown> | undefined;
  /** 最後に始めた URL の GeoJSON の取得です。取得し終えたら undefined に戻します（先に始めた取得の完了では戻しません）。 */
  private loadingToken: object | undefined;
  /**
   * {@link SimpleStyle.addTo | addTo} から {@link SimpleStyle.remove | remove} までの間は true です。
   * 取り除かれている間に取得し終えた GeoJSON は、地図に書き込みません（同じ ID で作り直した別の SimpleStyle のソースに書き込まないため）。
   */
  private added = false;
  /** {@link SimpleStyle.addTo | addTo} で追加したレイヤーの ID です。 */
  private addedLayerIds: string[] = [];
  private callFitBounds = false;
  private geojson!: FeatureCollection;
  private map!: MaplibreMap;
  private options: SimpleStyleOptions;

  private heatmap: HeatmapOptions | undefined;
  private extrusion: ReturnType<typeof normalizeExtrusion>;
  private _eventHandlers: {
    event: keyof MapLayerEventType;
    layer: string;
    // biome-ignore lint/suspicious/noExplicitAny: handlers have varying signatures
    handler: (...args: any[]) => void;
  }[] = [];

  /**
   * SimpleStyle を作成します。
   *
   * `geojson` に URL 文字列を渡した場合は、その URL から GeoJSON を非同期に取得します。
   * 取得の完了は `_loadingPromise` で待つことができます。
   *
   * @param geojson 表示する GeoJSON です。{@link FeatureCollection} または GeoJSON を返す URL 文字列を指定します。
   * @param options 表示オプションです。指定した項目のみが既定値を上書きします。既定値は
   *   `id: "geolonia-simple-style"`、`cluster: true`、`heatmap: false`、`clusterColor: "#ff0000"` です。
   */
  constructor(
    geojson: string | FeatureCollection,
    options?: Record<string, unknown>,
  ) {
    this.setGeoJSON(geojson);

    this.options = {
      id: "geolonia-simple-style",
      cluster: true,
      heatmap: false,
      clusterColor: "#ff0000",
      ...options,
    };
    this.heatmap = normalizeHeatmap(this.options.heatmap);
    this.extrusion = normalizeExtrusion(this.options.extrusion);
  }

  /**
   * 表示中のデータを新しい GeoJSON で差し替えます。
   *
   * フィーチャーをポイントとそれ以外（ポリゴン、ライン）に振り分け、
   * それぞれ対応するソースの内容を更新します。レイヤー自体の追加は行わないため、
   * あらかじめ {@link SimpleStyle.addTo | addTo} で地図に追加されている必要があります。
   *
   * @param geojson 差し替える {@link FeatureCollection} です。
   * @returns メソッドチェーンのための `this` を返します。
   */
  updateData(geojson: FeatureCollection) {
    this.setGeoJSON(geojson);

    const features = this.geojson.features;
    const polygonAndLines = features.filter(
      (feature: GeoJSON.Feature) =>
        feature.geometry.type.toLowerCase() !== "point",
    );
    const points = features.filter(
      (feature: GeoJSON.Feature) =>
        feature.geometry.type.toLowerCase() === "point",
    );

    (this.map.getSource(this.options.id) as GeoJSONSource)?.setData({
      type: "FeatureCollection",
      features: polygonAndLines,
    });

    (this.map.getSource(`${this.options.id}-points`) as GeoJSONSource)?.setData(
      {
        type: "FeatureCollection",
        features: points,
      },
    );

    this.applyDataDrivenPaint();

    return this;
  }

  /**
   * 地図にソースとレイヤーを追加して GeoJSON を表示します。
   *
   * ポリゴンとラインのソース、ポイント用のソース（クラスタリング設定付き）を追加し、
   * ポリゴンとラインのラベル用シンボルレイヤーを配置したうえで、
   * {@link SimpleStyle.setPolygonGeometries | setPolygonGeometries}、
   * {@link SimpleStyle.setLineGeometries | setLineGeometries}、
   * {@link SimpleStyle.setPointGeometries | setPointGeometries}、
   * {@link SimpleStyle.setCluster | setCluster} を呼び出して各ジオメトリのレイヤーを設定します。
   *
   * @param map 表示先の地図です。
   * @returns メソッドチェーンのための `this` を返します。
   *
   * @example
   * ```typescript
   * new SimpleStyle(geojson).addTo(map);
   * ```
   */
  addTo(map: MaplibreMap) {
    this.map = map;
    this.added = true;

    const features = this.geojson.features;
    const polygonAndLines = features.filter(
      (feature: GeoJSON.Feature) =>
        feature.geometry.type.toLowerCase() !== "point",
    );
    const points = features.filter(
      (feature: GeoJSON.Feature) =>
        feature.geometry.type.toLowerCase() === "point",
    );

    this.map.addSource(this.options.id, {
      type: "geojson",
      data: {
        type: "FeatureCollection",
        features: polygonAndLines,
      },
    });

    this.setPolygonGeometries();
    this.setLineGeometries();

    this.map.addSource(`${this.options.id}-points`, {
      type: "geojson",
      data: {
        type: "FeatureCollection",
        features: points,
      },
      cluster: this.options.cluster && !this.heatmap && !this.options.circle,
      clusterMaxZoom: 14,
      clusterRadius: 50,
    });

    this.map.addLayer({
      id: `${this.options.id}-polygon-symbol`,
      type: "symbol",
      source: this.options.id,
      filter: ["==", "$type", "Polygon"],
      paint: {
        "text-color": ["string", ["get", "text-color"], textColor],
        "text-halo-color": [
          "string",
          ["get", "text-halo-color"],
          textHaloColor,
        ],
        "text-halo-width": 1,
      },
      layout: {
        "text-field": ["get", "title"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-max-width": 12,
        "text-allow-overlap": false,
      },
    });

    this.map.addLayer({
      id: `${this.options.id}-linestring-symbol`,
      type: "symbol",
      source: this.options.id,
      filter: ["==", "$type", "LineString"],
      paint: {
        "text-color": ["string", ["get", "text-color"], textColor],
        "text-halo-color": [
          "string",
          ["get", "text-halo-color"],
          textHaloColor,
        ],
        "text-halo-width": 1,
      },
      layout: {
        "symbol-placement": "line",
        "text-field": ["get", "title"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-max-width": 12,
        "text-allow-overlap": false,
      },
    });

    if (this.heatmap) {
      this.setHeatmap();
    } else {
      this.setPointGeometries();
      this.setCluster();
    }
    this.applyDataDrivenPaint();
    this.addedLayerIds = this.layerIds().filter((id) => this.map.getLayer(id));

    return this;
  }

  /**
   * この SimpleStyle が追加したソースとレイヤーが、すべて今の地図のスタイルにあるかを返します。
   *
   * WebGL のコンテキストの復元や、`setStyle` の `transformStyle` で、追加したものが新しいスタイルに写されたかを
   * 判定するのに使います。
   *
   * @internal
   */
  isPresentOn(map: MaplibreMap): boolean {
    if (this.map !== map || this.addedLayerIds.length === 0) return false;
    const id = this.options.id;
    return (
      [id, `${id}-points`].every((sourceId) => map.getSource(sourceId)) &&
      this.addedLayerIds.every((layerId) => map.getLayer(layerId))
    );
  }

  /**
   * 保持している GeoJSON を、地図のソースに書き込み直します。URL から取得している間は何もしません（取得後に書き込まれます）。
   *
   * 新しいスタイルに写されたソースは、写した時点の中身なので、その後に取得し終えた GeoJSON が入っていないことがあります。
   *
   * @internal
   */
  syncData(): this {
    if (this.loadingToken === undefined) {
      this.updateData(this.geojson);
    }
    return this;
  }

  /**
   * データ全体の範囲に地図をフィットさせます。
   *
   * 現在の GeoJSON のフィーチャーからバウンディングボックスを算出し、そこへ地図を移動します。
   * フィーチャーが存在しない場合は何もしません。データを URL から取得中に呼び出した場合は、
   * フィット要求を保持しておき、取得完了後に自動でフィットします。ただし、取得の結果を使わないとき
   * （取得し終えたときに {@link SimpleStyle.remove | remove} されていた、取得している間に
   * {@link FeatureCollection} を渡した）は、フィット要求も取り消します。別の URL に取得を始め直した場合は、
   * その取得が終わったときにフィットします。
   *
   * @param options `map.fitBounds` に渡すオプションです。既定値は `duration: 3000`、`padding: 30` で、
   *   指定した項目のみがこれらを上書きします。
   * @returns メソッドチェーンのための `this` を返します。
   */
  fitBounds(options: FitBoundsOptions = {}) {
    this.callFitBounds = true;

    const _options = {
      duration: 3000,
      padding: 30,
      ...options,
    };

    let bounds: [number, number, number, number] | undefined;

    if (this.geojson.features.length > 0) {
      const bboxResult = bbox(this.geojson);

      if (bboxResult.length === 4) {
        bounds = bboxResult;
        // bbox が6値（高さを含む）の場合、地図に必要な4値（西、南、東、北）のみを取り出す
      } else if (bboxResult.length === 6) {
        bounds = [bboxResult[0], bboxResult[1], bboxResult[3], bboxResult[4]];
      }
    }

    if (bounds) {
      const map = this.map;
      window.requestAnimationFrame(() => {
        // 次のフレームまでに取り除かれていたら（地図を破棄したときを含む）、地図を動かさない
        if (!this.added || this.map !== map) return;
        map.fitBounds(bounds, _options);
      });
    }

    return this;
  }

  /**
   * ポリゴンの塗りレイヤーを設定します。
   *
   * `$type` が `Polygon` のフィーチャーを対象に塗りレイヤーを追加し、
   * `fill`、`fill-opacity`、`stroke`（輪郭色）の各 simplestyle プロパティを反映します。
   * あわせて {@link SimpleStyle.setPopup | setPopup} でこのレイヤーにポップアップを設定します。
   * 通常は {@link SimpleStyle.addTo | addTo} から呼び出されます。
   */
  setPolygonGeometries() {
    if (this.extrusion) {
      this.setPolygonExtrusion();
      return;
    }
    this.map.addLayer({
      id: `${this.options.id}-polygon`,
      type: "fill",
      source: this.options.id,
      filter: ["==", "$type", "Polygon"],
      paint: {
        "fill-color": polygonFillColor,
        "fill-opacity": [
          "number",
          ["get", "fill-opacity"],
          this.options.choropleth ? 0.7 : 1.0,
        ],
        "fill-outline-color": ["string", ["get", "stroke"], strokeColor],
      },
    });

    this.setPopup(this.map, `${this.options.id}-polygon`);
  }

  /**
   * ポリゴンを立体的に描くレイヤーを設定します。
   *
   * `extrusion` オプションを指定したときに、ポリゴンの塗りレイヤーの代わりに使います。
   * 高さと色は {@link SimpleStyle.applyDataDrivenPaint | applyDataDrivenPaint} がデータに合わせて設定します。
   * あわせて {@link SimpleStyle.setPopup | setPopup} でこのレイヤーにポップアップを設定します。
   * 通常は {@link SimpleStyle.setPolygonGeometries | setPolygonGeometries} から呼び出されます。
   */
  setPolygonExtrusion() {
    this.map.addLayer({
      id: `${this.options.id}-polygon-extrusion`,
      type: "fill-extrusion",
      source: this.options.id,
      filter: ["==", "$type", "Polygon"],
      paint: {
        "fill-extrusion-color": polygonFillColor,
        "fill-extrusion-height": 0,
        "fill-extrusion-base": 0,
        "fill-extrusion-opacity": 0.9,
      },
    });

    this.setPopup(this.map, `${this.options.id}-polygon-extrusion`);
  }

  /**
   * ラインのレイヤーを設定します。
   *
   * `$type` が `LineString` のフィーチャーを対象にラインレイヤーを追加し、
   * `stroke-width`（線幅）、`stroke`（線色）、`stroke-opacity`（不透明度）の各 simplestyle プロパティを反映します。
   * 線端と結合は丸めて描画します。あわせて {@link SimpleStyle.setPopup | setPopup} でこのレイヤーにポップアップを設定します。
   * 通常は {@link SimpleStyle.addTo | addTo} から呼び出されます。
   */
  setLineGeometries() {
    this.map.addLayer({
      id: `${this.options.id}-linestring`,
      type: "line",
      source: this.options.id,
      filter: ["==", "$type", "LineString"],
      paint: {
        "line-width": ["number", ["get", "stroke-width"], 2],
        "line-color": ["string", ["get", "stroke"], backgroundColor],
        "line-opacity": ["number", ["get", "stroke-opacity"], 1.0],
      },
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
    });

    this.setPopup(this.map, `${this.options.id}-linestring`);
  }

  /**
   * ポイントのレイヤーを設定します。
   *
   * クラスターに属さないポイントを対象に、2 種類のレイヤーを追加します。
   * `marker-symbol` を持たないポイントには円レイヤーを、
   * `marker-symbol` を持つポイントにはアイコンとラベルのシンボルレイヤーを使います。
   * `marker-size`（`small`、`large`、その他）に応じて円の半径やラベルのオフセットを変え、
   * `marker-color`、`stroke`、`title`、`text-color` などの simplestyle プロパティを反映します。
   * あわせて円レイヤーとシンボルレイヤーの双方に {@link SimpleStyle.setPopup | setPopup} でポップアップを設定します。
   * `circle` オプションを指定したときは、`marker-symbol` の有無にかかわらずすべてのポイントを円で描き、
   * シンボルレイヤーは追加しません。
   * 通常は {@link SimpleStyle.addTo | addTo} から呼び出されます。
   */
  setPointGeometries() {
    const circleOnly = !!this.options.circle;
    this.map.addLayer({
      id: `${this.options.id}-circle-points`,
      type: "circle",
      source: `${this.options.id}-points`,
      filter: circleOnly
        ? ["!has", "point_count"]
        : ["all", ["!has", "point_count"], ["!has", "marker-symbol"]],
      paint: {
        "circle-radius": pointRadius,
        "circle-color": pointColor,
        "circle-opacity": ["number", ["get", "fill-opacity"], 1.0],
        "circle-stroke-width": ["number", ["get", "stroke-width"], 1],
        "circle-stroke-color": ["string", ["get", "stroke"], strokeColor],
        "circle-stroke-opacity": ["number", ["get", "stroke-opacity"], 1.0],
      },
    });
    this.setPopup(this.map, `${this.options.id}-circle-points`);

    if (circleOnly) return;

    this.map.addLayer({
      id: `${this.options.id}-symbol-points`,
      type: "symbol",
      source: `${this.options.id}-points`,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "text-color": ["string", ["get", "text-color"], textColor],
        "text-halo-color": [
          "string",
          ["get", "text-halo-color"],
          textHaloColor,
        ],
        "text-halo-width": 1,
      },
      layout: {
        "icon-image": ["get", "marker-symbol"],
        "text-field": ["get", "title"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-max-width": 12,
        "text-allow-overlap": true,
        "icon-allow-overlap": true,
        "text-variable-anchor": ["top", "bottom", "left", "right"],
        "text-radial-offset": [
          "case",
          ["==", "small", ["get", "marker-size"]],
          1,
          ["==", "large", ["get", "marker-size"]],
          1.6,
          1.2,
        ],
      },
    });

    this.setPopup(this.map, `${this.options.id}-symbol-points`);
  }

  /**
   * ポイントのヒートマップレイヤーを設定します。
   *
   * `heatmap` オプションを指定したときに、ポイントのマーカーとクラスターの代わりに使います。
   * 重みは {@link SimpleStyle.applyDataDrivenPaint | applyDataDrivenPaint} がデータに合わせて設定します。
   * 通常は {@link SimpleStyle.addTo | addTo} から呼び出されます。
   */
  setHeatmap() {
    this.map.addLayer({
      id: `${this.options.id}-heatmap`,
      type: "heatmap",
      source: `${this.options.id}-points`,
      paint: {
        "heatmap-weight": 1,
        "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 9, 1, 14, 3],
        "heatmap-radius": 22,
        "heatmap-opacity": 0.85,
        "heatmap-color": heatmapColor(this.heatmap ?? {}),
      },
    });
  }

  /**
   * `choropleth`、`heatmap`、`circle`、`extrusion` オプションの式を、現在のデータに合わせて設定します。
   *
   * 値の範囲やカテゴリはデータから求めるため、{@link SimpleStyle.addTo | addTo} と
   * {@link SimpleStyle.updateData | updateData} のたびに呼び出します。
   */
  applyDataDrivenPaint() {
    if (!this.map) return;
    const id = this.options.id;
    const features = this.geojson.features;
    const set = (
      layer: string,
      name: Parameters<MaplibreMap["setPaintProperty"]>[1],
      value: Parameters<MaplibreMap["setPaintProperty"]>[2],
    ) => {
      if (this.map.getLayer(layer)) {
        this.map.setPaintProperty(layer, name, value);
      }
    };

    const choropleth = normalizeChoropleth(this.options.choropleth);
    if (choropleth) {
      set(
        `${id}-polygon`,
        "fill-color",
        choroplethColor(choropleth, features, polygonFillColor),
      );
    }
    const extrusion = this.extrusion;
    if (extrusion) {
      set(
        `${id}-polygon-extrusion`,
        "fill-extrusion-height",
        extrusionHeight(extrusion.height, features),
      );
      set(
        `${id}-polygon-extrusion`,
        "fill-extrusion-color",
        extrusionColor(extrusion.color, features, polygonFillColor),
      );
    }
    if (this.heatmap) {
      set(
        `${id}-heatmap`,
        "heatmap-weight",
        heatmapWeight(this.heatmap, features),
      );
    }
    const circle = this.options.circle;
    if (circle) {
      set(
        `${id}-circle-points`,
        "circle-radius",
        circleRadius(circle, features, pointRadius),
      );
      set(
        `${id}-circle-points`,
        "circle-color",
        circleColor(circle, features, pointColor),
      );
    }
  }

  /**
   * 指定したレイヤーにクリックでポップアップを表示するイベントハンドラーを設定します。
   *
   * クリックされたフィーチャーが `description` プロパティを持つ場合、その中心座標に
   * サニタイズ済みの HTML を表示するポップアップを追加します。あわせてホバー時に
   * カーソルを変えるハンドラーも設定します。登録したハンドラーは `_eventHandlers` に記録され、
   * {@link SimpleStyle.remove | remove} でまとめて解除されます。
   *
   * @param map ポップアップを表示する地図です。
   * @param source ハンドラーを設定する対象のレイヤー ID です。
   */
  async setPopup(map: MaplibreMap, source: string) {
    const clickHandler = async (e: MapLayerMouseEvent) => {
      if (!e.features?.[0]) return;
      const center = turfCenter(e.features[0]).geometry.coordinates as [
        number,
        number,
      ];
      const description = e.features[0].properties?.description;

      if (description) {
        const sanitizedDescription = await sanitizeDescription(description);
        new maplibregl.Popup()
          .setLngLat(center)
          .setHTML(sanitizedDescription)
          .addTo(map);
      }
    };

    const mouseEnterHandler = (e: MapLayerMouseEvent) => {
      if (e.features?.[0]?.properties?.description) {
        map.getCanvas().style.cursor = "pointer";
      }
    };

    const mouseLeaveHandler = () => {
      map.getCanvas().style.cursor = "";
    };

    map.on("click", source, clickHandler);
    map.on("mouseenter", source, mouseEnterHandler);
    map.on("mouseleave", source, mouseLeaveHandler);

    this._eventHandlers.push(
      { event: "click", layer: source, handler: clickHandler },
      { event: "mouseenter", layer: source, handler: mouseEnterHandler },
      { event: "mouseleave", layer: source, handler: mouseLeaveHandler },
    );
  }

  /**
   * クラスタリング用のレイヤーを設定します。
   *
   * `point_count` を持つクラスターを対象に、クラスターを表す円レイヤーと、
   * 件数（`point_count_abbreviated`）を表示するラベルのシンボルレイヤーを追加します。
   * 円の色は `clusterColor` オプションを使います。クラスターをクリックすると、
   * そのクラスターが展開するズームレベルまで地図を移動します。あわせてホバー時に
   * カーソルを変えるハンドラーも設定します。登録したハンドラーは `_eventHandlers` に記録され、
   * {@link SimpleStyle.remove | remove} でまとめて解除されます。通常は
   * {@link SimpleStyle.addTo | addTo} から呼び出されます。
   */
  setCluster() {
    this.map.addLayer({
      id: `${this.options.id}-clusters`,
      type: "circle",
      source: `${this.options.id}-points`,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": 20,
        "circle-color": this.options.clusterColor,
        "circle-opacity": 1.0,
      },
    });

    this.map.addLayer({
      id: `${this.options.id}-cluster-count`,
      type: "symbol",
      source: `${this.options.id}-points`,
      filter: ["has", "point_count"],
      layout: {
        "text-field": "{point_count_abbreviated}",
        "text-size": 14,
        "text-font": ["Noto Sans Regular"],
      },
    });

    const clusterLayer = `${this.options.id}-clusters`;

    const clusterClickHandler = async (e: MapLayerMouseEvent) => {
      const features = this.map.queryRenderedFeatures(e.point, {
        layers: [clusterLayer],
      });
      if (!features[0]) return;
      const clusterId = features[0].properties?.cluster_id;
      if (clusterId === undefined) return;
      const source = this.map.getSource(
        `${this.options.id}-points`,
      ) as GeoJSONSource;
      const zoom = await source.getClusterExpansionZoom(clusterId);

      this.map.easeTo({
        center: (features[0].geometry as GeoJSON.Point).coordinates as [
          number,
          number,
        ],
        zoom,
      });
    };

    const clusterEnterHandler = () => {
      this.map.getCanvas().style.cursor = "pointer";
    };

    const clusterLeaveHandler = () => {
      this.map.getCanvas().style.cursor = "";
    };

    this.map.on("click", clusterLayer, clusterClickHandler);
    this.map.on("mouseenter", clusterLayer, clusterEnterHandler);
    this.map.on("mouseleave", clusterLayer, clusterLeaveHandler);

    this._eventHandlers.push(
      { event: "click", layer: clusterLayer, handler: clusterClickHandler },
      {
        event: "mouseenter",
        layer: clusterLayer,
        handler: clusterEnterHandler,
      },
      {
        event: "mouseleave",
        layer: clusterLayer,
        handler: clusterLeaveHandler,
      },
    );
  }

  /**
   * 追加したソース、レイヤー、イベントハンドラーを地図から除去します。
   *
   * {@link SimpleStyle.setPopup | setPopup} や {@link SimpleStyle.setCluster | setCluster}
   * で登録したイベントハンドラーをすべて解除し、ポリゴン、ライン、ポイント、クラスターの各レイヤーと、
   * それらのソースを削除します。カーソルのスタイルも元に戻します。まだ地図に追加されていない場合は何もしません。
   * URL から GeoJSON を取得している間に取り除いた場合、取得した GeoJSON は地図に書き込まず、次に {@link SimpleStyle.addTo | addTo} したときに使います。
   *
   * @returns メソッドチェーンのための `this` を返します。
   */
  remove() {
    if (!this.map) return this;
    const id = this.options.id;
    this.added = false;

    for (const { event, layer, handler } of this._eventHandlers) {
      this.map.off(event, layer, handler);
    }
    this._eventHandlers = [];
    this.addedLayerIds = [];

    for (const layerId of this.layerIds()) {
      if (this.map.getLayer(layerId)) {
        this.map.removeLayer(layerId);
      }
    }
    for (const sourceId of [id, `${id}-points`]) {
      if (this.map.getSource(sourceId)) {
        this.map.removeSource(sourceId);
      }
    }

    this.map.getCanvas().style.cursor = "";

    return this;
  }

  /** この SimpleStyle が追加しうるレイヤーの ID です。 */
  private layerIds(): string[] {
    const id = this.options.id;
    return [
      `${id}-polygon-symbol`,
      `${id}-linestring-symbol`,
      `${id}-circle-points`,
      `${id}-symbol-points`,
      `${id}-polygon`,
      `${id}-polygon-extrusion`,
      `${id}-linestring`,
      `${id}-clusters`,
      `${id}-cluster-count`,
      `${id}-heatmap`,
    ];
  }

  /**
   * 内部で保持する GeoJSON を設定します。
   *
   * `geojson` が URL 文字列の場合は、いったん空のデータを設定したうえで、その URL から GeoJSON を
   * 非同期に取得します。取得中の Promise は `_loadingPromise` に保持され、取得完了後に
   * {@link SimpleStyle.updateData | updateData} で表示を更新します。フィット要求が保留されていれば
   * あわせてフィットします。取得し終えたときに地図から取り除かれていれば（{@link SimpleStyle.remove | remove} の後で、
   * まだ {@link SimpleStyle.addTo | addTo} し直していないとき）、表示の更新もフィットもせず、次の addTo で使います。
   * 取得している間に、もう一度 URL を渡して取得を始めた場合や、{@link FeatureCollection} を渡した場合は、先の取得の結果は使いません。応答が 2xx 以外の場合は空のデータとして扱い、通信や JSON の解析で
   * 例外が発生した場合はエラーをコンソールに出力します。
   * `geojson` が {@link FeatureCollection} の場合は、そのまま内部データとして設定します。
   *
   * @param geojson 設定する {@link FeatureCollection} または GeoJSON を返す URL 文字列です。
   */
  setGeoJSON(geojson: string | FeatureCollection) {
    if (typeof geojson === "string" && isURL(geojson)) {
      this.geojson = template;
      const token = {};
      this.loadingToken = token;

      const fetchGeoJSON = async () => {
        try {
          const response = await window.fetch(geojson);
          const data = response.ok ? await response.json() : template;
          // 後から別の取得を始めていたら、この結果は使わない
          if (this.loadingToken !== token) return;
          this.geojson = data;
          // 取り除かれていたら、地図には書き込まず、次の addTo で使う。フィットの要求も取り消す
          if (!this.added) {
            this.callFitBounds = false;
            return;
          }
          // updateData は取得の要求を取り消すので、その前にフィットの要求を控える
          const fit = this.callFitBounds;
          this.updateData(data);

          if (fit) {
            this.fitBounds();
            this.callFitBounds = false;
          }
        } catch (error) {
          console.error("[Geolonia] Failed to load GeoJSON:", error); // eslint-disable-line no-console
        } finally {
          if (this.loadingToken === token) this.loadingToken = undefined;
        }
      };

      this._loadingPromise = fetchGeoJSON();
    } else if (typeof geojson !== "string") {
      // 取得している間に GeoJSON を直接渡されたら、取得の結果は使わず、フィットの要求も取り消す
      this.loadingToken = undefined;
      this.callFitBounds = false;
      this.geojson = geojson;
    }
  }
}
