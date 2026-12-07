import { expect, test } from "@playwright/test";
import { waitForMapLoad } from "./helper";

type RemovableMap = {
  getSource: (id: string) => unknown;
  getLayer: (id: string) => unknown;
  getLayersOrder: () => string[];
  remove: () => void;
};

// MapLibre 6 は、破棄した地図の getSource、getLayer、getLayersOrder が undefined、undefined、空の配列を返す。
// MapLibre 5 は例外を投げるので、GeoloniaMap が揃えている。remove イベントでの片付け（SimpleStyle など）がこれに頼る。
test.describe("removed map", () => {
  test("should return undefined or an empty array instead of throwing", async ({
    page,
  }) => {
    await page.goto("/options.html");
    await waitForMapLoad(page);

    const result = await page.evaluate(() => {
      const map = (window as unknown as { map: RemovableMap }).map;
      const before = {
        layers: map.getLayersOrder().length,
        layer: map.getLayer(map.getLayersOrder()[0]) !== undefined,
      };
      map.remove();
      return {
        before,
        source: map.getSource("openmaptiles"),
        layer: map.getLayer("background"),
        order: map.getLayersOrder(),
      };
    });

    // 破棄する前は、スタイルのレイヤーが返る（上書きが、スタイルがあるときの結果を変えていない）
    expect(result.before.layers).toBeGreaterThan(0);
    expect(result.before.layer).toBe(true);
    expect(result.source).toBeUndefined();
    expect(result.layer).toBeUndefined();
    expect(result.order).toEqual([]);
  });
});
