import { expect, type Page, test } from "@playwright/test";
import {
  collectConsoleErrors,
  readCanvasPixelsUpperHalf,
  waitForMapLoad,
} from "./helper";

// apiUrl オプションで、`/sources` の取得先が変わることを確かめる。
// geolonia/midnight はソースが `https://api.geolonia.com/v1/sources` なので、
// maps-core が `/sources` の URL に差し替える。
const STYLE = "geolonia/midnight";
const FAKE_API = "https://fake-api.example.test/v1";

/** `/sources` へのリクエストの URL（クエリを除く）を集める。 */
function collectSourcesRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname.endsWith("/sources")) {
      urls.push(`${url.origin}${url.pathname}`);
    }
  });
  return urls;
}

test.describe("apiUrl option", () => {
  test.beforeEach(async ({ page }) => {
    // glyph は dev サーバへ寄せる (本番の CORS 未対応回避。geolonia-style.spec と同様)。
    await page.route("**/glyphs.geolonia.com/**", (route) => {
      const url = route
        .request()
        .url()
        .replace("glyphs.geolonia.com", "glyphs-dev.geolonia.com");
      route.continue({ url });
    });
  });

  test("requests /sources from apiUrl when it is given", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    // 偽の API への /sources を本物の API へ流し、地図が描けることまで確かめる。
    await page.route(`${FAKE_API}/**`, (route) => {
      const url = route
        .request()
        .url()
        .replace(FAKE_API, "https://api.geolonia.com/v1");
      route.continue({ url });
    });
    const sources = collectSourcesRequests(page);

    const apiUrl = encodeURIComponent(`${FAKE_API}/`);
    await page.goto(`/geolonia-style.html?style=${STYLE}&apiUrl=${apiUrl}`);
    await waitForMapLoad(page);

    expect(sources).toContain(`${FAKE_API}/sources`);
    expect(sources).not.toContain("https://api.geolonia.com/v1/sources");
    expect(await readCanvasPixelsUpperHalf(page)).toBe(true);
    expect(errors).toHaveLength(0);
  });

  test("requests /sources from api.geolonia.com/{stage} when it is omitted", async ({
    page,
  }) => {
    const sources = collectSourcesRequests(page);

    await page.goto(`/geolonia-style.html?style=${STYLE}`);
    await waitForMapLoad(page);

    expect(sources).toContain("https://api.geolonia.com/v1/sources");
  });
});
