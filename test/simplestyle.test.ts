/**
 * @vitest-environment jsdom
 */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockMap } from "./helpers/mock-map";

const geojson = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Point",
        coordinates: [139.77, 35.685],
      },
    },
  ],
};

const emptyGeojson = {
  type: "FeatureCollection",
  features: [],
};

describe("SimpleStyle", () => {
  it("should create sources and layers as expected", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(geojson).addTo(map);

    expect(Object.keys(map.sources)).toEqual([
      "geolonia-simple-style",
      "geolonia-simple-style-points",
    ]);
    expect(map.layers.length).toBe(8);
  });

  it("should support custom ID", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(geojson, { id: "custom-id" }).addTo(map);

    expect(Object.keys(map.sources)).toEqual(["custom-id", "custom-id-points"]);
    expect(map.layers.length).toBe(8);
  });

  it("should call map.fitBounds with correct bbox", async () => {
    const multiFeatureGeojson = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "Point",
            coordinates: [139.0, 35.0],
          },
        },
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "Point",
            coordinates: [140.0, 36.0],
          },
        },
      ],
    };

    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const fitBoundsSpy = vi.spyOn(map, "fitBounds");

    // fitBounds uses requestAnimationFrame, so we need to mock it
    const origRAF = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    };

    new SimpleStyle(multiFeatureGeojson).addTo(map).fitBounds();

    expect(fitBoundsSpy).toHaveBeenCalledTimes(1);
    const [bounds] = fitBoundsSpy.mock.calls[0];
    // bbox should be [west, south, east, north] = [minLng, minLat, maxLng, maxLat]
    expect(bounds).toEqual([139.0, 35.0, 140.0, 36.0]);

    window.requestAnimationFrame = origRAF;
  });

  it("should strip altitude from a 6-value bbox before calling fitBounds", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const fitBoundsSpy = vi.spyOn(map, "fitBounds");
    const raf = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        cb(0);
        return 0;
      });

    try {
      new SimpleStyle({
        ...geojson,
        bbox: [139, 35, 10, 140, 36, 100],
      })
        .addTo(map)
        .fitBounds();

      expect(fitBoundsSpy).toHaveBeenCalledTimes(1);
      expect(fitBoundsSpy.mock.calls[0][0]).toEqual([139, 35, 140, 36]);
    } finally {
      raf.mockRestore();
    }
  });

  it("does not move the map when it is removed before the next animation frame", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const fitBoundsSpy = vi.spyOn(map, "fitBounds");

    // 次のフレームの処理を控えておき、remove() の後に実行する
    const frames: FrameRequestCallback[] = [];
    const origRAF = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      frames.push(cb);
      return 0;
    };
    const geojson: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: [139.0, 35.0] },
        },
      ],
    };
    try {
      const simpleStyle = new SimpleStyle(geojson).addTo(map).fitBounds();
      simpleStyle.remove();
      for (const frame of frames) frame(0);
      expect(fitBoundsSpy).not.toHaveBeenCalled();
    } finally {
      window.requestAnimationFrame = origRAF;
    }
  });

  it("should handle empty GeoJSON", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(emptyGeojson).addTo(map).fitBounds();

    expect(Object.keys(map.sources)).toEqual([
      "geolonia-simple-style",
      "geolonia-simple-style-points",
    ]);
    expect(map.layers.length).toBe(8);
    // fitBounds should not fire on empty geojson (no extent)
    expect(map.bounds).toBe(false);
  });

  it("should update GeoJSON data", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(emptyGeojson).addTo(map);

    expect(
      (
        map.sources["geolonia-simple-style-points"] as {
          data: { features: unknown[] };
        }
      ).data.features.length,
    ).toBe(0);

    ss.updateData(geojson);

    expect(
      (
        map.sources["geolonia-simple-style-points"] as {
          data: { features: unknown[] };
        }
      ).data.features.length,
    ).toBe(1);
  });

  it("should load GeoJSON from URL", async () => {
    const mockGeojson = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: [
              [139.687, 35.734],
              [139.769, 35.734],
            ],
          },
        },
      ],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve(mockGeojson),
        }),
      ),
    );

    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle("https://example.com/data.geojson");
    ss.addTo(map).fitBounds();

    await ss._loadingPromise;

    const source = map.sources["geolonia-simple-style"] as {
      data: { features: { geometry: { type: string } }[] };
    };
    expect(source.data.features[0].geometry.type).toBe("LineString");

    vi.unstubAllGlobals();
  });

  it("should handle fetch failure gracefully", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          json: () => Promise.resolve({}),
        }),
      ),
    );

    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle("https://example.com/404.geojson");
    ss.addTo(map).fitBounds();

    await ss._loadingPromise;

    expect(Object.keys(map.sources)).toEqual([
      "geolonia-simple-style",
      "geolonia-simple-style-points",
    ]);
    expect(map.bounds).toBe(false);

    vi.unstubAllGlobals();
  });

  it("should have icon-allow-overlap and text-allow-overlap on symbol-points layer", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(geojson).addTo(map);

    const symbolLayer = map.layers.find(
      (l) => l.id === "geolonia-simple-style-symbol-points",
    ) as { layout: Record<string, boolean> };
    expect(symbolLayer).toBeDefined();
    expect(symbolLayer.layout["icon-allow-overlap"]).toBe(true);
    expect(symbolLayer.layout["text-allow-overlap"]).toBe(true);
  });

  it("should remove all layers and sources on remove()", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(geojson).addTo(map);

    expect(map.layers.length).toBe(8);
    expect(Object.keys(map.sources).length).toBe(2);

    ss.remove();

    expect(map.layers.length).toBe(0);
    expect(Object.keys(map.sources).length).toBe(0);
  });

  it("should unregister all events on remove()", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const onSpy = vi.spyOn(map, "on");
    const offSpy = vi.spyOn(map, "off");
    const ss = new SimpleStyle(geojson).addTo(map);

    ss.remove();

    expect(offSpy.mock.calls.length).toBe(onSpy.mock.calls.length);
  });

  it("isPresentOn() is true only while every added source and layer is on the map", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(geojson);
    expect(ss.isPresentOn(map)).toBe(false);

    ss.addTo(map);
    expect(ss.isPresentOn(map)).toBe(true);
    // 別の地図では false
    expect(ss.isPresentOn(new MockMap())).toBe(false);

    // レイヤーが 1 つでも欠けたら false
    map.removeLayer("geolonia-simple-style-polygon");
    expect(ss.isPresentOn(map)).toBe(false);

    ss.remove();
    expect(ss.isPresentOn(map)).toBe(false);
  });

  it("isPresentOn() is false when only the sources are on the map", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(geojson).addTo(map);
    for (const layer of [...map.layers]) map.removeLayer(layer.id as string);

    expect(ss.isPresentOn(map)).toBe(false);
  });

  it("syncData() writes the held GeoJSON to the sources", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(geojson).addTo(map);
    // 写した時点の空のデータに置き換わったソース
    map.getSource("geolonia-simple-style-points")?.setData?.(emptyGeojson);

    ss.syncData();

    const points = map.getSource("geolonia-simple-style-points");
    expect((points?.data as typeof geojson | undefined)?.features).toHaveLength(
      1,
    );
  });

  it("does not write a GeoJSON fetched after remove() to the map, but keeps it for the next addTo", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    let respond: (value: unknown) => void = () => {};
    const fetchSpy = vi.spyOn(window, "fetch").mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }) as Promise<Response>,
    );
    try {
      const map = new MockMap();
      const old = new SimpleStyle("https://example.com/data.geojson").addTo(
        map,
      );
      old.fitBounds();
      old.remove();
      // 同じ ID で作り直した SimpleStyle のソース
      new SimpleStyle(emptyGeojson).addTo(map);
      const setDataSpy = vi.fn();
      const source = map.getSource("geolonia-simple-style-points");
      if (source) source.setData = setDataSpy;
      const fitSpy = vi.spyOn(map, "fitBounds");

      respond({ ok: true, json: async () => geojson });
      await old._loadingPromise;

      expect(setDataSpy).not.toHaveBeenCalled();
      expect(fitSpy).not.toHaveBeenCalled();

      // 取り除いた SimpleStyle を別の地図に追加し直すと、取得した GeoJSON を使う
      const other = new MockMap();
      old.addTo(other);
      expect(
        (
          other.getSource("geolonia-simple-style-points")?.data as
            | typeof geojson
            | undefined
        )?.features,
      ).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("syncData() does nothing while the GeoJSON is being fetched", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    let respond: (value: unknown) => void = () => {};
    const fetchSpy = vi.spyOn(window, "fetch").mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }) as Promise<Response>,
    );
    try {
      const map = new MockMap();
      const ss = new SimpleStyle("https://example.com/data.geojson").addTo(map);
      const setDataSpy = vi.fn();
      const source = map.getSource("geolonia-simple-style-points");
      if (source) source.setData = setDataSpy;

      ss.syncData();
      expect(setDataSpy).not.toHaveBeenCalled();

      // 取得し終えたら、取得した GeoJSON が書き込まれ、その後の syncData も書き込む
      respond({ ok: true, json: async () => geojson });
      await ss._loadingPromise;
      expect(setDataSpy).toHaveBeenCalledTimes(1);
      ss.syncData();
      expect(setDataSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("writes a GeoJSON fetched after it was removed and added again", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    let respond: (value: unknown) => void = () => {};
    const fetchSpy = vi.spyOn(window, "fetch").mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }) as Promise<Response>,
    );
    try {
      const map = new MockMap();
      const ss = new SimpleStyle("https://example.com/data.geojson").addTo(map);
      ss.remove();
      ss.addTo(map);

      respond({ ok: true, json: async () => geojson });
      await ss._loadingPromise;

      expect(
        (
          map.getSource("geolonia-simple-style-points")?.data as
            | typeof geojson
            | undefined
        )?.features,
      ).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keeps waiting in syncData() while a later fetch is still running", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const responders: ((value: unknown) => void)[] = [];
    const fetchSpy = vi.spyOn(window, "fetch").mockImplementation(
      () =>
        new Promise((resolve) => {
          responders.push(resolve);
        }) as Promise<Response>,
    );
    try {
      const map = new MockMap();
      const ss = new SimpleStyle("https://example.com/a.geojson").addTo(map);
      const first = ss._loadingPromise;
      ss.setGeoJSON("https://example.com/b.geojson");

      // 先に始めた取得が終わっても、後の取得はまだ終わっていない
      responders[0]({ ok: true, json: async () => emptyGeojson });
      await first;
      const setDataSpy = vi.fn();
      const source = map.getSource("geolonia-simple-style-points");
      if (source) source.setData = setDataSpy;
      ss.syncData();
      expect(setDataSpy).not.toHaveBeenCalled();

      responders[1]({ ok: true, json: async () => geojson });
      await ss._loadingPromise;
      ss.syncData();
      expect(setDataSpy).toHaveBeenLastCalledWith({
        type: "FeatureCollection",
        features: geojson.features,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ignores an earlier fetch that finishes after a later one", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const responders: ((value: unknown) => void)[] = [];
    const fetchSpy = vi.spyOn(window, "fetch").mockImplementation(
      () =>
        new Promise((resolve) => {
          responders.push(resolve);
        }) as Promise<Response>,
    );
    try {
      const map = new MockMap();
      const ss = new SimpleStyle("https://example.com/a.geojson").addTo(map);
      const first = ss._loadingPromise;
      ss.setGeoJSON("https://example.com/b.geojson");
      const second = ss._loadingPromise;

      responders[1]({ ok: true, json: async () => geojson });
      await second;
      responders[0]({ ok: true, json: async () => emptyGeojson });
      await first;
      ss.syncData();

      expect(
        (
          map.getSource("geolonia-simple-style-points")?.data as
            | typeof geojson
            | undefined
        )?.features,
      ).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keeps a FeatureCollection given while a URL was being fetched", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    let respond: (value: unknown) => void = () => {};
    const fetchSpy = vi.spyOn(window, "fetch").mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }) as Promise<Response>,
    );
    try {
      const map = new MockMap();
      const ss = new SimpleStyle("https://example.com/data.geojson").addTo(map);
      const loading = ss._loadingPromise;
      ss.updateData(geojson as Parameters<typeof ss.updateData>[0]);

      respond({ ok: true, json: async () => emptyGeojson });
      await loading;

      expect(
        (
          map.getSource("geolonia-simple-style-points")?.data as
            | typeof geojson
            | undefined
        )?.features,
      ).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  describe("a pending fitBounds() request when the fetched GeoJSON is not used", () => {
    const origRAF = window.requestAnimationFrame;
    let responders: ((value: unknown) => void)[];
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      // fitBounds は requestAnimationFrame の中で map.fitBounds を呼ぶので、同期で実行する
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 0;
      };
      responders = [];
      fetchSpy = vi.spyOn(window, "fetch").mockImplementation(
        () =>
          new Promise((resolve) => {
            responders.push(resolve);
          }) as Promise<Response>,
      );
    });

    afterEach(() => {
      window.requestAnimationFrame = origRAF;
      fetchSpy.mockRestore();
    });

    it("is dropped when a FeatureCollection replaces the fetch, so a later fetch does not fit", async () => {
      const { SimpleStyle } = await import("../src/lib/simplestyle");
      const map = new MockMap();
      const fitSpy = vi.spyOn(map, "fitBounds");
      const ss = new SimpleStyle("https://example.com/a.geojson").addTo(map);
      const first = ss._loadingPromise;
      ss.fitBounds();
      ss.updateData(geojson as Parameters<typeof ss.updateData>[0]);

      responders[0]({ ok: true, json: async () => geojson });
      await first;
      expect(fitSpy).not.toHaveBeenCalled();

      // 頼んでいないフィットが、後の取得の完了で起きない
      ss.setGeoJSON("https://example.com/b.geojson");
      responders[1]({ ok: true, json: async () => geojson });
      await ss._loadingPromise;
      expect(fitSpy).not.toHaveBeenCalled();
    });

    it("is dropped when the SimpleStyle was removed, so a later fetch does not fit", async () => {
      const { SimpleStyle } = await import("../src/lib/simplestyle");
      const map = new MockMap();
      const fitSpy = vi.spyOn(map, "fitBounds");
      const ss = new SimpleStyle("https://example.com/a.geojson").addTo(map);
      const first = ss._loadingPromise;
      ss.fitBounds();
      ss.remove();

      responders[0]({ ok: true, json: async () => geojson });
      await first;
      expect(fitSpy).not.toHaveBeenCalled();

      ss.addTo(map);
      ss.setGeoJSON("https://example.com/b.geojson");
      responders[1]({ ok: true, json: async () => geojson });
      await ss._loadingPromise;
      expect(fitSpy).not.toHaveBeenCalled();
    });

    it("is kept when another URL replaces the fetch, and the later fetch fits", async () => {
      const { SimpleStyle } = await import("../src/lib/simplestyle");
      const map = new MockMap();
      const fitSpy = vi.spyOn(map, "fitBounds");
      const ss = new SimpleStyle("https://example.com/a.geojson").addTo(map);
      const first = ss._loadingPromise;
      ss.fitBounds();
      ss.setGeoJSON("https://example.com/b.geojson");
      const second = ss._loadingPromise;

      responders[0]({ ok: true, json: async () => geojson });
      await first;
      expect(fitSpy).not.toHaveBeenCalled();

      responders[1]({ ok: true, json: async () => geojson });
      await second;
      expect(fitSpy).toHaveBeenCalledTimes(1);
    });
  });

  it("should be safe to call remove() twice", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(geojson).addTo(map);

    ss.remove();
    expect(() => ss.remove()).not.toThrow();
  });

  it("should create cluster layers", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(geojson).addTo(map);

    const clusterLayer = map.layers.find(
      (l) => l.id === "geolonia-simple-style-clusters",
    );
    const clusterCountLayer = map.layers.find(
      (l) => l.id === "geolonia-simple-style-cluster-count",
    );
    expect(clusterLayer).toBeDefined();
    expect(clusterCountLayer).toBeDefined();
  });

  it("should apply cluster color", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(geojson, { clusterColor: "#00ff00" }).addTo(map);

    const clusterLayer = map.layers.find(
      (l) => l.id === "geolonia-simple-style-clusters",
    ) as { paint: Record<string, unknown> };
    expect(clusterLayer).toBeDefined();
    expect(clusterLayer.paint["circle-color"]).toBe("#00ff00");
  });

  it("should register click events for popup and cluster layers", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const onSpy = vi.spyOn(map, "on");
    new SimpleStyle(geojson).addTo(map);

    const clickCalls = onSpy.mock.calls.filter(
      (call) => call[0] === "click" && typeof call[2] === "function",
    );
    const layers = clickCalls.map(([, layer]) => layer).sort();
    expect(layers).toEqual(
      [
        "geolonia-simple-style-polygon",
        "geolonia-simple-style-linestring",
        "geolonia-simple-style-circle-points",
        "geolonia-simple-style-symbol-points",
        "geolonia-simple-style-clusters",
      ].sort(),
    );
  });

  it("should separate Point features from Polygon/LineString into different sources", async () => {
    const mixedGeojson = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: [139.77, 35.68] },
        },
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [139.0, 35.0],
                [140.0, 35.0],
                [140.0, 36.0],
                [139.0, 36.0],
                [139.0, 35.0],
              ],
            ],
          },
        },
      ],
    };

    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(mixedGeojson).addTo(map);

    const mainSource = map.sources["geolonia-simple-style"] as {
      data: { features: { geometry: { type: string } }[] };
    };
    const pointsSource = map.sources["geolonia-simple-style-points"] as {
      data: { features: { geometry: { type: string } }[] };
    };

    // Main source should have only Polygon (non-Point features)
    expect(mainSource.data.features.length).toBe(1);
    expect(mainSource.data.features[0].geometry.type).toBe("Polygon");

    // Points source should have only Point features
    expect(pointsSource.data.features.length).toBe(1);
    expect(pointsSource.data.features[0].geometry.type).toBe("Point");
  });
});

describe("SimpleStyle data-driven options", () => {
  const square = (value: unknown) => ({
    type: "Feature",
    properties: { value, fill: "#000000" },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [139.0, 35.0],
          [140.0, 35.0],
          [140.0, 36.0],
          [139.0, 35.0],
        ],
      ],
    },
  });
  const spot = (properties: Record<string, unknown>) => ({
    type: "Feature",
    properties,
    geometry: { type: "Point", coordinates: [139.77, 35.68] },
  });
  const paintOf = (map: MockMap, id: string) =>
    (
      map.getLayer(`geolonia-simple-style-${id}`) as {
        paint: Record<string, unknown>;
      }
    ).paint;

  it("should color polygons by the choropleth property instead of fill", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(
      { type: "FeatureCollection", features: [square(0), square(100)] },
      { choropleth: "value" },
    ).addTo(map);

    const fill = paintOf(map, "polygon")["fill-color"] as unknown[];
    // 値が数値の地物は value で塗り、地物の fill は値がない地物の代わりにだけ使う
    expect(fill[0]).toBe("case");
    expect((fill[2] as unknown[])[0]).toBe("interpolate");
    expect(JSON.stringify(fill[2])).toContain('["get","value"]');
  });

  it("should color polygons by category when choropleth colors is a color map", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(
      { type: "FeatureCollection", features: [square("商業"), square("住居")] },
      {
        choropleth: {
          property: "value",
          colors: { 住居: "#fde68a", 商業: "#f87171" },
        },
      },
    ).addTo(map);

    const fill = paintOf(map, "polygon")["fill-color"] as unknown[];
    // 対応表に無い値の地物は、地物の fill で塗る
    expect(fill.slice(0, 6)).toEqual([
      "match",
      ["to-string", ["get", "value"]],
      "住居",
      "#fde68a",
      "商業",
      "#f87171",
    ]);
    expect(JSON.stringify(fill[6])).toContain('"fill"');
  });

  it("should recompute the choropleth range when the data is updated", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(
      { type: "FeatureCollection", features: [] },
      { choropleth: { property: "value", colors: ["#aaa", "#ddd"] } },
    ).addTo(map);

    ss.updateData({
      type: "FeatureCollection",
      features: [square(10), square(20)] as GeoJSON.Feature[],
    });

    const fill = paintOf(map, "polygon")["fill-color"] as unknown[];
    expect(fill[2]).toEqual([
      "interpolate",
      ["linear"],
      ["get", "value"],
      10,
      "#aaa",
      20,
      "#ddd",
    ]);
  });

  it("should draw points as a heatmap without clusters or markers", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(
      {
        type: "FeatureCollection",
        features: [spot({ weight: 1 }), spot({ weight: 5 })],
      },
      { heatmap: "weight" },
    ).addTo(map);

    expect(
      (map.sources["geolonia-simple-style-points"] as { cluster: boolean })
        .cluster,
    ).toBe(false);
    const heatmap = map.getLayer("geolonia-simple-style-heatmap") as {
      type: string;
      paint: Record<string, unknown>;
    };
    expect(heatmap.type).toBe("heatmap");
    expect(JSON.stringify(heatmap.paint["heatmap-weight"])).toContain(
      '["get","weight"]',
    );
    expect(map.getLayer("geolonia-simple-style-circle-points")).toBeUndefined();
    expect(map.getLayer("geolonia-simple-style-clusters")).toBeUndefined();
  });

  it("should size and color circles by properties without clustering", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(
      {
        type: "FeatureCollection",
        features: [
          spot({ weight: 0, category: "カフェ", "marker-color": "#000" }),
          spot({ weight: 6, category: "書店" }),
        ],
      },
      { circle: { size: "weight", color: "category" } },
    ).addTo(map);

    expect(
      (map.sources["geolonia-simple-style-points"] as { cluster: boolean })
        .cluster,
    ).toBe(false);
    const paint = paintOf(map, "circle-points");
    expect(JSON.stringify(paint["circle-radius"])).toContain(
      '["get","weight"]',
    );
    expect((paint["circle-color"] as unknown[])[0]).toBe("match");
  });

  it("should remove the heatmap layer on remove()", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(geojson, { heatmap: true }).addTo(map).remove();

    expect(map.layers.length).toBe(0);
    expect(Object.keys(map.sources).length).toBe(0);
  });

  it("should draw every point as a circle, including ones with marker-symbol", async () => {
    const spots = JSON.parse(
      readFileSync("example/sample-spots.geojson", "utf8"),
    );
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(spots, { circle: { color: "category" } }).addTo(map);

    const circles = map.getLayer("geolonia-simple-style-circle-points") as {
      filter: unknown;
    };
    expect(JSON.stringify(circles.filter)).not.toContain("marker-symbol");
    // 400 点のタイトルとアイコンが円に重ならないよう、シンボルは描かない
    expect(map.getLayer("geolonia-simple-style-symbol-points")).toBeUndefined();
  });

  it("should extrude polygons by height and color them by another property", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const withRatio = (value: number, ratio: number) => {
      const f = square(value);
      f.properties = { ...f.properties, ratio };
      return f;
    };
    new SimpleStyle(
      {
        type: "FeatureCollection",
        features: [withRatio(0, 0.1), withRatio(100, 0.3)],
      },
      { extrusion: { height: "value", color: "ratio" }, choropleth: "value" },
    ).addTo(map);

    const layer = map.getLayer("geolonia-simple-style-polygon-extrusion") as {
      type: string;
      paint: Record<string, unknown>;
    };
    expect(layer.type).toBe("fill-extrusion");
    expect(JSON.stringify(layer.paint["fill-extrusion-height"])).toContain(
      '["get","value"]',
    );
    const color = layer.paint["fill-extrusion-color"] as unknown[];
    expect(color[0]).toBe("case");
    expect(JSON.stringify(color[2])).toContain('["get","ratio"]');
    // 平らな塗りを重ねると立体の下に透けて見えるので、塗りのレイヤーは追加しない
    expect(map.getLayer("geolonia-simple-style-polygon")).toBeUndefined();
  });

  it("should recompute the extrusion height when the data is updated", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const ss = new SimpleStyle(
      { type: "FeatureCollection", features: [] },
      { extrusion: { height: { property: "value", maxHeight: 100 } } },
    ).addTo(map);

    ss.updateData({
      type: "FeatureCollection",
      features: [square(10), square(20)] as GeoJSON.Feature[],
    });

    const height = paintOf(map, "polygon-extrusion")[
      "fill-extrusion-height"
    ] as unknown[];
    expect(height[2]).toEqual([
      "interpolate",
      ["linear"],
      ["get", "value"],
      0,
      0,
      20,
      100,
    ]);
  });

  it("should register the popup on the extrusion layer and remove it", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    const onSpy = vi.spyOn(map, "on");
    const ss = new SimpleStyle(
      { type: "FeatureCollection", features: [square(1)] },
      { extrusion: "value" },
    ).addTo(map);

    const clickLayers = onSpy.mock.calls
      .filter((call) => call[0] === "click" && typeof call[2] === "function")
      .map(([, layer]) => layer);
    expect(clickLayers).toContain("geolonia-simple-style-polygon-extrusion");
    expect(clickLayers).not.toContain("geolonia-simple-style-polygon");
    ss.remove();
    expect(map.layers.length).toBe(0);
  });

  it("should use heightScale instead of maxHeight", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(
      { type: "FeatureCollection", features: [square(10), square(20)] },
      {
        extrusion: {
          height: { property: "value", heightScale: 2, maxHeight: 100 },
        },
      },
    ).addTo(map);

    const height = paintOf(map, "polygon-extrusion")[
      "fill-extrusion-height"
    ] as unknown[];
    expect(height[2]).toEqual(["max", 0, ["*", ["get", "value"], 2]]);
  });

  it("should keep the flat polygon layer when extrusion has no height", async () => {
    const { SimpleStyle } = await import("../src/lib/simplestyle");
    const map = new MockMap();
    new SimpleStyle(
      { type: "FeatureCollection", features: [square(1)] },
      // 型のない呼び出し元から height なしで渡されたとき
      { extrusion: { color: "value" } },
    ).addTo(map);

    expect(map.getLayer("geolonia-simple-style-polygon")).toBeDefined();
    expect(
      map.getLayer("geolonia-simple-style-polygon-extrusion"),
    ).toBeUndefined();
  });
});
