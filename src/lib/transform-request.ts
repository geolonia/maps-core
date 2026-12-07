import type {
  RequestParameters,
  RequestTransformFunction,
  ResourceType,
} from "maplibre-gl";
import { isGeoloniaTilesHost } from "./util";

export type TransformRequestContext = {
  apiKey: string;
  stage: string;
  sessionId: string;
  /** Geolonia の `/sources` エンドポイントの URL。`key` と `sessionId` 付き */
  sourcesUrl: string;
  userTransformRequest?: RequestTransformFunction | null;
};

/**
 * Geolonia の `/sources` エンドポイントの URL を、`key` と `sessionId` を付けて組み立てる。
 *
 * `apiUrl` が空でなければそのベース URL を使い、`stage` は使わない。
 * 省略するか空文字なら `https://api.geolonia.com/${stage}` を使う。
 * 値を URL として解析し、パスの末尾のスラッシュを取り除いてから `/sources` を付ける。
 *
 * @throws `apiUrl` が絶対 URL でないと、`URL` コンストラクタが `TypeError` を投げる。
 * @throws `apiUrl` のスキームが `http:` か `https:` でないと `TypeError` を投げる。
 */
export function buildSourcesUrl({
  apiUrl,
  stage,
  apiKey,
  sessionId,
}: {
  apiUrl?: string;
  stage: string;
  apiKey: string;
  sessionId: string;
}): string {
  // 先に解析してから、パスの末尾だけを扱う。文字列のまま末尾のスラッシュを削ると、
  // "https://" が "https:" になり、"https:/sources" が https://sources/ と解析されてしまう。
  const sourcesUrl = new URL(apiUrl || `https://api.geolonia.com/${stage}`);
  if (sourcesUrl.protocol !== "https:" && sourcesUrl.protocol !== "http:") {
    throw new TypeError(
      `[Geolonia] apiUrl must be an http(s) URL: ${sourcesUrl.protocol}`,
    );
  }
  let path = sourcesUrl.pathname;
  // 正規表現 /\/+$/ は "/" が多いと遅くなる（CodeQL js/polynomial-redos）ので、末尾から 1 文字ずつ削る
  while (path.endsWith("/")) path = path.slice(0, -1);
  sourcesUrl.pathname = `${path}/sources`;
  sourcesUrl.searchParams.set("key", apiKey);
  sourcesUrl.searchParams.set("sessionId", sessionId);
  return sourcesUrl.toString();
}

type GeoloniaTransformResult = {
  /** 利用者の `transformRequest` に渡す URL */
  url: string;
  /** maps-core が変換したリクエスト。対象外なら undefined */
  request?: RequestParameters;
};

/**
 * Geolonia のソースとスプライトのリクエストを変換する。
 */
function transformGeoloniaRequest(
  url: string,
  resourceType: ResourceType | undefined,
  { apiKey, stage, sessionId, sourcesUrl }: TransformRequestContext,
): GeoloniaTransformResult {
  if (resourceType === "Source" && url.startsWith("https://api.geolonia.com")) {
    return { url: sourcesUrl, request: { url: sourcesUrl } };
  }

  let transformedUrl = url;
  if (url.startsWith("geolonia://")) {
    const tilesMatch = url.match(
      /^geolonia:\/\/tiles\/(?<username>.+)\/(?<customtileId>.+)/,
    );
    if (tilesMatch?.groups) {
      transformedUrl = `https://tileserver.geolonia.com/customtiles/${tilesMatch.groups.customtileId}/tiles.json`;
    }
  }

  const transformedUrlObj = new URL(transformedUrl);
  const geoloniaTilesHost = isGeoloniaTilesHost(transformedUrlObj);

  if (resourceType === "Source" && geoloniaTilesHost) {
    if (
      stage === "dev" &&
      transformedUrlObj.hostname === "tileserver.geolonia.com"
    ) {
      transformedUrlObj.hostname = "tileserver-dev.geolonia.com";
    }
    transformedUrlObj.searchParams.set("sessionId", sessionId);
    transformedUrlObj.searchParams.set("key", apiKey);
    const transformed = transformedUrlObj.toString();
    return { url: transformed, request: { url: transformed } };
  }

  if (
    (resourceType === "SpriteJSON" || resourceType === "SpriteImage") &&
    transformedUrl.match(/^https:\/\/api\.geolonia\.com\/(dev|v1)\/sprites\//)
  ) {
    const pathParts = transformedUrlObj.pathname.split("/");
    pathParts[1] = stage;
    transformedUrlObj.pathname = pathParts.join("/");
    transformedUrlObj.searchParams.set("key", apiKey);
    const transformed = transformedUrlObj.toString();
    return { url: transformed, request: { url: transformed } };
  }

  return { url: transformedUrl };
}

function isThenable<T>(value: unknown): value is PromiseLike<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * GeoloniaMap が MapLibre に渡す `transformRequest` を作る。
 *
 * 利用者の `transformRequest` には、maps-core が変換した後の URL を渡す。
 * 利用者の関数が値を返したときはその値を、`undefined` を返したときは
 * maps-core の変換結果を使う。Promise を返したときも、解決値が `undefined`
 * なら同じく maps-core の変換結果を使う。
 */
export function createTransformRequest(
  context: TransformRequestContext,
): RequestTransformFunction {
  const { userTransformRequest } = context;
  return (
    url: string,
    resourceType?: ResourceType,
  ): RequestParameters | Promise<RequestParameters> | undefined => {
    const core = transformGeoloniaRequest(url, resourceType, context);
    if (typeof userTransformRequest !== "function") {
      return core.request;
    }

    const userResult = userTransformRequest(core.url, resourceType);
    if (isThenable(userResult)) {
      // 解決値が undefined だと MapLibre は URL を取り出せないので、ここで補う。
      // 別 realm の Promise など instanceof Promise にならないものも Promise として扱う
      return Promise.resolve(userResult).then(
        (resolved) => resolved ?? core.request ?? { url: core.url },
      );
    }
    return userResult ?? core.request;
  };
}
