import type {
  ControlPosition,
  GetResourceResponse,
  Source,
  StyleOptions,
  StyleSpecification,
  StyleSwapOptions,
  TransformStyleFunction,
} from "maplibre-gl";
import * as maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import CustomAttributionControl from "./controls/attribution";
import { GeoloniaControl } from "./controls/geolonia-logo";
import GeoloniaMarker from "./geolonia-marker";

import { Mask, normalizeMask } from "./mask";
import { SimpleStyle } from "./simplestyle";
import SimpleStyleVector from "./simplestyle-vector";

// PMTiles protocol registration (once per runtime)
let pmtilesRegistered = false;
function ensurePMTiles(): void {
  if (pmtilesRegistered) return;
  pmtilesRegistered = true;
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", protocol.tile);
}

import type { GeoloniaMapOptions } from "../types";
import { keyring } from "./keyring";
import { normalizeConstructorArg } from "./legacy-options";
import { addRasterTiles } from "./raster-tiles";
import { createTransformRequest } from "./transform-request";
import {
  type GetImageCallback,
  getLang,
  getSessionId,
  getStyle,
  handleErrorMode,
  handleRestrictedMode,
  loadImageCompatibility,
  parseControlOption,
  parseSimpleVector,
} from "./util";

type Projection = NonNullable<GeoloniaMapOptions["projection"]>;

/** スタイルの `projection` を書き換えた複製を返します。渡されたスタイルは変えません。 */
function withProjection(
  style: StyleSpecification,
  projection: Projection,
): StyleSpecification {
  return { ...style, projection: { type: projection } };
}

/** 利用者の transformStyle の結果に、投影を書き込む transformStyle を返します。 */
function transformWithProjection(
  transformStyle: TransformStyleFunction,
  projection: Projection,
): TransformStyleFunction {
  return (previous, next) =>
    withProjection(transformStyle(previous, next), projection);
}

type Container = HTMLElement & {
  geoloniaMap?: GeoloniaMap;
};

/**
 * MapLibre GL JS の `Map` を拡張し、Geolonia 固有の機能を追加した地図クラスです。
 *
 * API キーによる認証、Geolonia のスタイルやタイルへの接続、PMTiles プロトコルの登録、
 * デフォルトマーカーや各種コントロール、SimpleStyle による GeoJSON 表示、
 * ジェスチャ操作、3D 表示などを、コンストラクタに渡す {@link GeoloniaMapOptions}
 * だけで有効にできます。
 *
 * コンストラクタには {@link GeoloniaMapOptions} オブジェクトを渡します。
 * ただし旧 embed API との後方互換のため、CSS セレクタ文字列や `HTMLElement`
 * を直接渡すこともできます。その場合はコンテナ要素の `data-*` 属性が
 * オプションとして読み込まれます。
 *
 * 同一のコンテナ要素に対して二重にインスタンスを生成しようとした場合は、
 * 新たに生成せず、既存のインスタンスをそのまま返します（シングルトン）。
 *
 * `Map` を継承しているため、`addLayer`、`addSource`、`on`、`getZoom` など
 * MapLibre GL JS の API はすべてそのまま利用できます。
 *
 * @example
 * ```typescript
 * const map = new GeoloniaMap({
 *   container: "#map",
 *   apiKey: "YOUR-API-KEY",
 *   style: "geolonia/basic-v2",
 *   center: [139.7671, 35.6812],
 *   zoom: 14,
 * });
 *
 * map.on("load", () => {
 *   console.log("地図の読み込みが完了しました");
 * });
 * ```
 *
 * @example
 * 後方互換の書き方として、コンテナのセレクタ文字列だけを渡すこともできます。
 * この場合は `data-*` 属性から設定を読み込みます。
 * ```typescript
 * // <div id="map" data-zoom="14" data-center="139.7671, 35.6812"></div>
 * const map = new GeoloniaMap("#map");
 * ```
 */
export default class GeoloniaMap extends maplibregl.Map {
  /** `projection` オプションの値です。`setStyle` で、スタイルのオブジェクトか transformStyle の結果に投影を書き込むときに使います。 */
  private projectionOption: Projection | undefined;
  private geoloniaSourcesUrl!: URL;
  /**
   * このインスタンスが追加したローディング表示です。`load` か {@link GeoloniaMap.remove | remove} で外します。
   * 同じコンテナに作り直した別の地図の表示を消さないよう、コンテナの中を探さずにこの要素だけを外します。
   */
  private loadingElement: HTMLDivElement | undefined;
  /**
   * {@link GeoloniaMap.remove | remove} を呼んだかどうかです。2 回目の呼び出しで片付けを繰り返さないために使います。
   * コンストラクタは `super()` を try の中で呼ぶので、tsconfig の target が ES2022 未満（今は ES2020）のあいだは、useDefineForClassFields の設定によらず
   * 初期値つきのフィールドを置けない（TS2401）。宣言だけにして、
   * 未設定（`undefined`）を「まだ呼んでいない」として扱う。
   */
  private removed: boolean | undefined;

  /**
   * 地図を生成します。
   *
   * `apiKey` や `stage` が指定されていればキーリングに設定し、スタイル
   * （既定は `"geolonia/basic-v2"`）を実際の style.json の URL に解決してから
   * MapLibre GL JS の `Map` を初期化します。あわせて Geolonia のロゴ、出典表示、
   * ナビゲーションなどのコントロールを追加し、読み込み完了後にはローディング表示の
   * 除去、デフォルトマーカーの配置、ジェスチャ操作やスタイル拡張の適用を行います。
   *
   * `arg` にコンテナを直接指定する後方互換の形式では、そのコンテナの `data-*`
   * 属性から設定を読み込みます。指定したコンテナに既に地図が生成済みの場合は、
   * 新規生成せず既存のインスタンスを返します。
   *
   * @param arg 地図の設定です。{@link GeoloniaMapOptions} オブジェクトのほか、
   *   後方互換としてコンテナを指す CSS セレクタ文字列や `HTMLElement` も指定できます。
   * @throws コンテナ要素が見つからない場合に `Error` を投げます。
   * @throws Geolonia のスタイルを API キーなしで使おうとした場合に `Error` を投げます。
   * @throws MapLibre GL JS の `Map` の初期化に失敗した場合、コンテナにエラー表示を
   *   行ったうえで、その例外を再スローします。
   *
   * @example
   * ```typescript
   * const map = new GeoloniaMap({
   *   container: "#map",
   *   apiKey: "YOUR-API-KEY",
   *   center: [139.7671, 35.6812],
   *   zoom: 14,
   * });
   * ```
   */
  // biome-ignore lint/correctness/noUnreachableSuper: intentional singleton pattern - returns existing map instance before super()
  constructor(arg: string | HTMLElement | GeoloniaMapOptions) {
    // Backward compatibility: accept a bare container (CSS selector string or
    // HTMLElement) like the old embed API. In that legacy form the container's
    // `data-*` attributes are read into options; the object form is unchanged.
    const options = normalizeConstructorArg(arg);

    // Register PMTiles protocol on first map creation
    ensurePMTiles();

    // Set API key and stage from options
    if (options.apiKey) {
      keyring.setApiKey(options.apiKey);
    }
    if (options.stage) {
      keyring.setStage(options.stage);
    }

    // Resolve language
    const lang =
      options.lang === "auto" || !options.lang ? getLang() : options.lang;

    // Resolve style
    const styleName = (options.style as string) || "geolonia/basic-v2";
    keyring.isGeoloniaStyle = keyring.isGeoloniaStyleCheck(styleName);
    const resolvedStyle = getStyle(styleName, {
      lang,
      apiKey: options.apiKey || keyring.apiKey,
    });

    // Resolve container
    const container = (
      typeof options.container === "string"
        ? document.querySelector(options.container) ||
          document.getElementById(options.container)
        : options.container
    ) as Container | null;

    if (!container) {
      throw new Error(
        `[Geolonia] No HTML elements found. Please ensure the map container element exists.`,
      );
    }

    if (container.geoloniaMap) {
      // biome-ignore lint/correctness/noConstructorReturn: intentional singleton pattern
      return container.geoloniaMap;
    }

    // Build MapLibre options
    const apiKey = options.apiKey || keyring.apiKey;
    const stage = options.stage || keyring.stage;
    const apiUrl = `https://api.geolonia.com/${stage}`;

    const sessionId = getSessionId(40);
    const sourcesUrl = new URL(`${apiUrl}/sources`);
    sourcesUrl.searchParams.set("key", apiKey);
    sourcesUrl.searchParams.set("sessionId", sessionId);

    const transformRequest = createTransformRequest({
      apiKey,
      stage,
      sessionId,
      sourcesUrl: sourcesUrl.toString(),
      userTransformRequest: options.transformRequest,
    });

    // Loading UI
    let loading: HTMLDivElement | undefined;
    const showLoader = options.loader !== false;
    if (showLoader) {
      loading = document.createElement("div");
      loading.className = "loading-geolonia-map";
      loading.innerHTML = `<div class="lds-grid"><div></div><div></div><div></div>
          <div></div><div></div><div></div><div></div><div></div><div></div></div>`;
      container.appendChild(loading);
    }

    const mapOptions = {
      ...options,
      container,
      style: resolvedStyle,
      hash: options.hash ?? false,
      localIdeographFontFamily:
        options.localIdeographFontFamily ?? "sans-serif",
      attributionControl: false as const,
      transformRequest,
    };

    // Remove Geolonia-specific options before passing to MapLibre
    for (const key of [
      "apiKey",
      "stage",
      "lang",
      "projection",
      "marker",
      "markerColor",
      "openPopup",
      "customMarker",
      "customMarkerOffset",
      "loader",
      "gestureHandling",
      "navigationControl",
      "geolocateControl",
      "fullscreenControl",
      "scaleControl",
      "geoloniaControl",
      "geojson",
      "cluster",
      "clusterColor",
      "choropleth",
      "heatmap",
      "circle",
      "extrusion",
      "simpleVector",
      "mask",
      "rasterTiles",
      "3d",
      "errorMessage",
    ] as const) {
      delete (mapOptions as Record<string, unknown>)[key];
    }

    let projection: Projection | undefined;
    if (options.projection === "mercator" || options.projection === "globe") {
      projection = options.projection;
      // 利用者が地図を作るときに transformStyle を渡したら、その結果に投影を書き込む。MapLibre 6.16 以降はこれを地図に保存し、
      // 最初の読み込みと、setStyle に transformStyle が渡されないときに使う（6.15 以前は使わない）。
      // 利用者の transformStyle なので、MapLibre の「前のスタイルの読み込みを待つ」挙動はこれによって増えない
      if (typeof options.transformStyle === "function") {
        mapOptions.transformStyle = transformWithProjection(
          options.transformStyle,
          projection,
        );
      }
    } else if (options.projection != null) {
      console.error(
        '[Geolonia] The projection must be "mercator" or "globe". It is ignored:',
        options.projection,
      );
    }

    try {
      super(mapOptions);
    } catch (error) {
      // 初期化に失敗した以上ローディングは終わらないので、先に消す。
      // 消さないと `errorMessage: false` のとき「読み込み中」のまま見えてしまう。
      // 同じコンテナにある別の地図の表示を消さないよう、自分が追加した要素だけを外す。
      loading?.remove();
      handleErrorMode(container, { message: options.errorMessage });
      throw error;
    }

    this.geoloniaSourcesUrl = sourcesUrl;
    this.loadingElement = loading;

    // super() の後の初期化が例外を投げると、インスタンスは呼び出し元に返らず、呼び出し元は remove() を呼べない。
    // ローディング表示と初期化の途中の地図をコンテナに残さないよう、ここで破棄してから投げ直す（#174）
    try {
      this.setUp(options, container, lang, projection);
    } catch (error) {
      try {
        this.remove();
      } catch (removeError) {
        // 破棄の失敗より、初期化の失敗を呼び出し元に伝える。破棄は途中で止まり、コンテナに残るものがありうるので、コンソールには出す
        console.error(
          "[Geolonia] Failed to clean up the map after its initialization failed:",
          removeError,
        );
      }
      throw error;
    }

    container.geoloniaMap = this;

    // biome-ignore lint/correctness/noConstructorReturn: intentional singleton pattern
    return this;
  }

  /**
   * `super()` の後の初期化です。コントロールの追加と、地図のイベント（読み込み、スタイルの適用、エラー）の購読を行います。
   * 例外を投げたときは、コンストラクタが地図を破棄してから投げ直します。
   */
  private setUp(
    options: GeoloniaMapOptions,
    container: Container,
    lang: NonNullable<GeoloniaMapOptions["lang"]>,
    projection: Projection | undefined,
  ): void {
    // Controls
    // Note: GeoloniaControl should be placed before another controls.
    // Because this control should be "very" bottom-left(default) or the attributed position.
    const geoloniaCtrl = parseControlOption(options.geoloniaControl ?? true);
    this.addControl(
      new GeoloniaControl(),
      geoloniaCtrl.position as ControlPosition,
    );

    this.addControl(new CustomAttributionControl(), "bottom-right");

    const fullscreen = parseControlOption(options.fullscreenControl ?? false);
    if (fullscreen.enabled) {
      this.addControl(
        new maplibregl.FullscreenControl(),
        fullscreen.position as ControlPosition,
      );
    }

    const nav = parseControlOption(options.navigationControl ?? true);
    if (nav.enabled) {
      // visualizePitch でコンパスが傾きも表し、クリックで向きと傾きの両方を
      // 戻すようになる。傾けた地図を真上から見る状態へ戻す手段になる。
      this.addControl(
        new maplibregl.NavigationControl({ visualizePitch: true }),
        nav.position as ControlPosition,
      );
    }

    const geolocate = parseControlOption(options.geolocateControl ?? false);
    if (geolocate.enabled) {
      this.addControl(
        new maplibregl.GeolocateControl({}),
        geolocate.position as ControlPosition,
      );
    }

    const scale = parseControlOption(options.scaleControl ?? false);
    if (scale.enabled) {
      this.addControl(
        new maplibregl.ScaleControl({}),
        scale.position as ControlPosition,
      );
    }

    // 投影は MapLibre ではスタイルの設定で、スタイルを差し替えると、スタイルの投影（無ければ mercator）に戻る。
    // できるときは、スタイルを適用する前に投影を書き込む（上のコンストラクタの処理と下の setStyle）。
    // 書き込めなかったとき（最初の URL のスタイルなど）のために、読み込んだ後（style.load）にも、違っていれば指定し直す。
    // 利用者が transformStyle を渡していないときに、地図を作るときの transformStyle を足して書き込む方式は採らない。
    // MapLibre は transformStyle があると前のスタイルの読み込みを待つので、最初のスタイルの取得に失敗すると以後の setStyle が
    // 適用されず、読み込み前の remove() でもスタイルの破棄が遅れるため
    this.projectionOption = projection;
    if (projection) {
      this.on("style.load", () => {
        if (this.getProjection()?.type !== projection) {
          this.setProjection({ type: projection });
        }
      });
    }

    // On load
    this.on("load", (event) => {
      const map = event.target;

      this.removeLoader();

      // Gesture handling
      if (options.gestureHandling !== false) {
        import("@geolonia/maplibre-gesture-handling")
          .then(({ default: GestureHandling }) => {
            const body = document.body;
            const html = document.documentElement;
            const isScrollable =
              body.scrollHeight > body.clientHeight ||
              html.scrollHeight > html.clientHeight;
            if (isScrollable) {
              map.addControl(new GestureHandling({ lang }));
            }
          })
          .catch(() => {
            // gesture handling not available
          });
      }

      // Default marker
      if (options.marker && options.center) {
        const c = options.center;
        const center: [number, number] = Array.isArray(c)
          ? [c[0], c[1]]
          : "lng" in c
            ? [c.lng, c.lat]
            : [c.lon, c.lat];

        let marker: GeoloniaMarker;
        if (options.customMarker) {
          const customEl = document.querySelector(
            options.customMarker,
          ) as HTMLElement | null;
          if (customEl) {
            customEl.style.display = "block";
            marker = new GeoloniaMarker({
              element: customEl,
              offset: options.customMarkerOffset || [0, 0],
            })
              .setLngLat(center)
              .addTo(map);
          } else {
            marker = new GeoloniaMarker({ color: options.markerColor })
              .setLngLat(center)
              .addTo(map);
          }
        } else {
          marker = new GeoloniaMarker({ color: options.markerColor })
            .setLngLat(center)
            .addTo(map);
        }

        // Popup from container's inner HTML content
        const content = container.dataset?.popupContent;
        if (content) {
          const popup = new maplibregl.Popup({ offset: [0, -25] }).setHTML(
            content,
          );
          marker.setPopup(popup);
          if (options.openPopup) {
            marker.togglePopup();
          }
        } else if (options.openPopup) {
          // 内容が無い openPopup の場合はクリック可能としてマークするだけにする
        }

        marker.getElement().classList.add("geolonia-clickable-marker");
      }
    });

    // Style extensions (RasterTiles, SimpleStyle, SimpleVector, Mask, 3D)
    // 新しいスタイルを適用するたびに（style.load）、拡張のソースとレイヤーを追加し直す。
    // style.load は、スタイルを読み込み直したときと、差分の適用で変更があったときに発火する（MapLibre の Style._load と Style.setState）。
    // 差分の適用で変更が無ければ発火しないが、そのときは拡張のソースとレイヤーもそのまま残っている。
    // WebGL のコンテキストの復元と Worker の再起動でも、MapLibre がスナップショットから読み込み直すので発火する。
    // そのときと、setStyle の transformStyle で写されたときは、追加済みのソースとレイヤーが新しいスタイルにあるので、作り直さない。
    // 前のスタイルで作った Mask。作り直す前に取り除き、取得中の境界の GeoJSON を止める
    let mask: Mask | undefined;
    // 前のスタイルで作った SimpleStyleVector と SimpleStyle
    let simpleVector: SimpleStyleVector | undefined;
    let simpleStyle: SimpleStyle | undefined;
    // 地図を破棄したら、取得中の境界の GeoJSON と URL の GeoJSON の結果を、破棄した地図に書き込ませない（#189）。
    // remove イベントは MapLibre がスタイルを破棄した後に発火するので、どちらの remove() もスタイルにあるか確かめてから取り除く
    this.once("remove", () => {
      mask?.remove();
      simpleStyle?.remove();
      // 登録したリスナーも外す
      simpleVector?.remove();
    });
    this.on("style.load", () => {
      // simpleVector や geojson より先に重ねる。後に重ねると、symbol レイヤの無い
      // スタイルで geojson のラベルが「最初の symbol レイヤ」になり、その下に入ってしまう。
      if (options.rasterTiles) {
        try {
          addRasterTiles(this, options.rasterTiles);
        } catch (error) {
          console.error("[Geolonia] Failed to add the raster tiles:", error);
        }
      }

      if (options.simpleVector) {
        // 拡張ごとに失敗を閉じ込め、後に続く拡張と、style.load の他のリスナーを止めない
        try {
          if (!simpleVector?.isPresentOn(this)) {
            // 前の SimpleStyleVector の登録したリスナーと、一部だけ写されたソースとレイヤーを取り除いてから作る（#187）
            simpleVector?.remove();
            simpleVector = new SimpleStyleVector(
              parseSimpleVector(options.simpleVector),
            );
            simpleVector.addTo(this);
          }
        } catch (error) {
          console.error("[Geolonia] Failed to add the simple vector:", error);
        }
      }

      const maskOptions = normalizeMask(options.mask);
      // setStyle の transformStyle で、前に作った Mask のソースとレイヤー（境界線を含む）が新しいスタイルに写されたときは、作り直さない。
      // 前の Mask は地図に追加されたままなので、取得中の GeoJSON もそちらが書き込む。
      // 一部だけが写されたとき（ソースだけ、境界線が無いなど）は作り直す（前の Mask の remove() が写されたものを取り除く）。
      // 前に作った Mask が無いとき（初回）は、同じ ID のものがスタイルにあっても Mask.addTo に任せ、断るエラーを出させる
      const carriedOver = mask?.isPresentOn(this) === true;
      if (maskOptions && !carriedOver) {
        // マスクの指定が不正でも、後に続く geojson と 3D の処理は止めない
        try {
          mask?.remove();
          mask = new Mask(maskOptions).addTo(this);
          // geojson と simpleVector はそれぞれの範囲にフィットするので、どちらも無いときだけ境界にフィットする。
          // MapLibre の bounds で表示範囲を指定したときも、それを上書きしない
          if (
            !options.center &&
            !options.bounds &&
            !options.geojson &&
            !options.simpleVector
          ) {
            mask.fitBounds();
          }
        } catch (error) {
          console.error("[Geolonia] Failed to add the mask:", error);
        }
      }

      if (options.geojson) {
        try {
          if (simpleStyle?.isPresentOn(this)) {
            // 写されたソースは写した時点の中身なので、その後に取得し終えた GeoJSON を書き込み直す
            simpleStyle.syncData();
          } else {
            // 前の SimpleStyle の登録したイベントのリスナーと、一部だけ写されたソースとレイヤーを取り除いてから作る
            simpleStyle?.remove();
            simpleStyle = new SimpleStyle(options.geojson, {
              cluster: options.cluster !== false,
              clusterColor: options.clusterColor || "#ff0000",
              choropleth: options.choropleth,
              heatmap: options.heatmap,
              circle: options.circle,
              extrusion: options.extrusion,
            });
            simpleStyle.addTo(this);

            if (!options.center) {
              simpleStyle.fitBounds();
            }
          }
        } catch (error) {
          console.error("[Geolonia] Failed to add the GeoJSON:", error);
        }
      }

      if (options["3d"] === true) {
        try {
          const style = this.getStyle();
          if (style?.layers) {
            for (const layer of style.layers) {
              const metadata = (layer as { metadata?: Record<string, boolean> })
                .metadata;
              if (metadata?.["visible-on-3d"]) {
                this.setLayoutProperty(layer.id, "visibility", "visible");
              }
              if (metadata?.["hide-on-3d"]) {
                this.setLayoutProperty(layer.id, "visibility", "none");
              }
            }
          }
        } catch (error) {
          console.error("[Geolonia] Failed to apply the 3D layers:", error);
        }
      }
    });

    // Handle server errors
    this.on("error", async (error) => {
      // 破棄した地図に遅れて届いたエラーでは何もしない。制限モードの処理はコンテナの子ノードを消すので、
      // 同じコンテナに作り直した別の地図を消してしまう（#176）
      if (this.removed) return;
      if (error.error && (error.error as { status?: number }).status === 402) {
        handleRestrictedMode(this);
      }
    });
  }

  /**
   * 地図のスタイルを差し替えます。
   *
   * `style` が文字列の場合は、Geolonia のスタイル論理名（`"geolonia/basic-v2"`
   * など）、style.json の URL、相対パスのいずれかとして解釈し、実際の URL に
   * 解決してから適用します。解決の際の言語はブラウザ言語に従い、API キーは
   * キーリングに設定済みの値を使います。`StyleSpecification` オブジェクトを
   * 直接渡した場合は、`projection` オプションが無ければそのまま適用します。
   *
   * `projection` オプションを指定した地図では、スタイルの投影をオプションの値にします（渡したオブジェクトは変えません）。
   * 詳しくは {@link GeoloniaMapOptions} の `projection` を参照してください。
   *
   * @param style 新しいスタイルです。スタイル論理名や URL などの文字列、または
   *   `StyleSpecification` オブジェクトを指定します。
   * @param options MapLibre GL JS に渡すスタイル差し替えオプションです。
   *   既定は空のオブジェクトです。
   * @returns メソッドチェーンのために自身を返します。
   * @throws Geolonia のスタイルを API キーなしで使おうとした場合に `Error` を投げます。
   *
   * @example
   * ```typescript
   * const map = new GeoloniaMap({ container: "#map", apiKey: "YOUR-API-KEY" });
   * map.setStyle("geolonia/gsi");
   * ```
   */
  setStyle(
    style: string | StyleSpecification,
    options: StyleSwapOptions & StyleOptions = {},
  ): this {
    if (style !== null && typeof style === "string") {
      style = getStyle(style, { lang: getLang(), apiKey: keyring.apiKey });
    }

    // projection オプションがあれば、できるときはスタイルを適用する前に投影を書き込む。途中でスタイルの投影に切り替わらず、
    // 利用者が setProjection で変えた投影も、差分の適用で確実に戻る。書き込めないときは style.load で指定し直す（コンストラクタを参照）。
    // コンテキストの復元と Worker の再起動も、MapLibre がスタイルのオブジェクトでこの setStyle を呼ぶので、ここを通る
    const projection = this.projectionOption;
    if (projection) {
      const transformStyle = options.transformStyle;
      if (typeof transformStyle === "function") {
        // 渡された transformStyle の結果に書き込む
        options = {
          ...options,
          transformStyle: transformWithProjection(transformStyle, projection),
        };
      } else if (style !== null && typeof style === "object") {
        style = withProjection(style, projection);
      } else if (typeof style === "string" && this.style?._loaded === true) {
        // URL のスタイルは、今のスタイルの読み込みが終わっていれば、この呼び出しにだけ投影を書き込む transformStyle を渡す。
        // MapLibre が前のスタイルの読み込みを待つのは、今のスタイルの読み込みが終わっていないとき
        // （Map._updateStyle の `options.transformStyle && this.style && !this.style._loaded`）だけなので、待ちは起きない。
        // 公開の isStyleLoaded() はソースと画像の読み込みまで見るので、この判定とは揃わない。そのため内部の _loaded を見る
        // （将来の版で無くなれば、ここでは書き込まず、style.load で指定し直す経路になる）。
        // MapLibre 6.16 以降は、地図を作るときの transformStyle を地図に保存し（_transformStyle）、setStyle に transformStyle が
        // 渡されないときに使う。それを土台にして書き込み、利用者の transformStyle を落とさない（6.15 以前は保存しないので土台は無い）。
        // `transformStyle: undefined` を明示したときは、MapLibre も保存したものを使わないので、土台にしない
        const mapTransformStyle =
          "transformStyle" in options ? undefined : this._transformStyle;
        options = {
          ...options,
          transformStyle: mapTransformStyle
            ? transformWithProjection(mapTransformStyle, projection)
            : (_previous, next) => withProjection(next, projection),
        };
      }
    }

    super.setStyle.call(this, style, options);

    return this;
  }

  /**
   * 地図を破棄し、DOM のイベントや WebGL などの内部のリソースを解放します（`on()` で登録したリスナーは残ります）。
   *
   * MapLibre GL JS の破棄処理に加えて、コンテナ要素に登録されているのがこのインスタンスであれば、
   * その参照（`geoloniaMap`）を削除します。これにより、同じコンテナで再度
   * {@link GeoloniaMap} を生成した際に、破棄済みのインスタンスが返されることを防ぎます。
   * 読み込みが終わる前に破棄したときは、このインスタンスが追加したローディング表示も外します。
   * 一度 `remove()` を呼んだインスタンスで再び呼び出しても何もしません（同じコンテナに作り直した別の地図に影響しません）。
   * MapLibre の片付けが途中で例外を投げた場合も、やり直しません（解放されないまま残るリソースがありえます）。
   *
   * @example
   * ```typescript
   * const map = new GeoloniaMap({ container: "#map", apiKey: "YOUR-API-KEY" });
   * // 不要になったら破棄します
   * map.remove();
   * ```
   */
  remove(): void {
    // MapLibre の remove() は 2 回目の呼び出しを防がず、コンテナから maplibregl-map クラスを外すなどの片付けをもう一度行う。
    // 同じコンテナに作り直した別の地図を壊さないよう、破棄済みなら何もしない。
    // MapLibre の内部の状態（_removed）には頼らず、片付けを始める前に自分のフラグを立てる。
    // そのため MapLibre の片付けが途中で例外を投げたときは、remove() をもう一度呼んでもやり直さない
    // （作り直した別の地図を壊さないことを優先する）
    if (this.removed) return;
    this.removed = true;
    const container = this.getContainer() as Container;
    // load の前に破棄したときも、ローディング表示を残さない
    this.removeLoader();
    // MapLibre の remove() は最後に remove イベントを発火する。そのリスナーが同じコンテナに作り直したとき、
    // 破棄中のこのインスタンスが返らないよう、登録は MapLibre の片付けより前に外す（MapLibre の片付けが例外を投げても外れている）。
    // コンテナに別の地図が登録されているときは、その登録は消さない（防御のための比較）
    if (container.geoloniaMap === this) {
      delete container.geoloniaMap;
    }
    super.remove.call(this);
  }

  /**
   * ソースを返します。スタイルが無い（破棄した）地図では `undefined` を返します。
   *
   * MapLibre 6 は、破棄した地図の `getSource` が `undefined` を返します。MapLibre 5 は内部のスタイルが無いので例外を投げます。
   * `remove` イベントで `SimpleStyle` や `Mask` などが片付けのために呼んでも例外にならないよう、MapLibre 6 に揃えます。
   */
  getSource<TSource extends Source>(id: string): TSource | undefined {
    return this.style ? super.getSource<TSource>(id) : undefined;
  }

  /** レイヤーを返します。スタイルが無い（破棄した）地図では `undefined` を返します（理由は {@link GeoloniaMap.getSource | getSource} を参照）。 */
  getLayer(id: string) {
    return this.style ? super.getLayer(id) : undefined;
  }

  /** レイヤーの ID を描画順に返します。スタイルが無い（破棄した）地図では空の配列を返します（理由は {@link GeoloniaMap.getSource | getSource} を参照）。 */
  getLayersOrder(): string[] {
    return this.style ? super.getLayersOrder() : [];
  }

  /** このインスタンスが追加したローディング表示を外します。外した後や、表示していないときは何もしません。 */
  private removeLoader(): void {
    this.loadingElement?.remove();
    this.loadingElement = undefined;
  }

  /**
   * 画像を読み込み、結果をコールバックで受け取ります（後方互換のコールバック形式）。
   *
   * 読み込みに成功すると `callback(null, image, expiry)`、失敗すると
   * `callback(error)` の形で呼び出されます。
   *
   * @param url 読み込む画像の URL です。
   * @param callback 読み込み結果を受け取るコールバックです。
   */
  loadImage(url: string, callback: GetImageCallback): void;
  /**
   * 画像を読み込み、`Promise` で結果を受け取ります。
   *
   * @param url 読み込む画像の URL です。
   * @returns 読み込んだ画像を含むレスポンスに解決される `Promise` を返します。
   */
  loadImage(
    url: string,
  ): Promise<GetResourceResponse<HTMLImageElement | ImageBitmap>>;
  /**
   * 画像を読み込みます。
   *
   * `callback` を渡した場合は後方互換のコールバック形式で結果を受け取り、戻り値は
   * `undefined` になります。`callback` を省略した場合は `Promise` を返します。
   *
   * @param url 読み込む画像の URL です。
   * @param callback 省略可能です。指定した場合はコールバック形式で結果を受け取ります。
   * @returns `callback` を省略した場合は、読み込んだ画像を含むレスポンスに解決される
   *   `Promise` を返します。`callback` を指定した場合は `undefined` を返します。
   *
   * @example
   * ```typescript
   * const map = new GeoloniaMap({ container: "#map", apiKey: "YOUR-API-KEY" });
   * map.on("load", async () => {
   *   const image = await map.loadImage("https://example.com/marker.png");
   *   map.addImage("custom-marker", image.data);
   * });
   * ```
   */
  loadImage(
    url: string,
    callback?: GetImageCallback,
  ): Promise<GetResourceResponse<HTMLImageElement | ImageBitmap>> | undefined {
    const promise = super.loadImage(url);

    if (callback) {
      loadImageCompatibility(promise, callback);
    } else {
      return promise;
    }
  }
}
