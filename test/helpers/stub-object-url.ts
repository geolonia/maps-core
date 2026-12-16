/**
 * `URL.createObjectURL()` を、決まった文字列を返すスタブに置き換えます（vitest.config.ts の `setupFiles`）。
 *
 * MapLibre 5 は import しただけでこれを呼びます。Vitest の jsdom 環境の実装は jsdom の内部ファイルに依存していて、
 * jsdom の更新で例外を投げることがあります（vitest-dev/vitest#12288）。テストは Blob の中身を使いません。
 */
if (typeof window !== "undefined") {
  window.URL.createObjectURL = () => "blob:mock";
}
