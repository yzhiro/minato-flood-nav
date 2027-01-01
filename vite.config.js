import { defineConfig } from 'vite';
import cesium from 'vite-plugin-cesium';

// 外部データの中継。ブラウザから直接読むとCORSで止まる可能性があるものを通す。
// 公開するときは、公開先のサーバーにも同じ中継が必要。
const proxy = {
  '/api/hazard': {
    target: 'https://disaportaldata.gsi.go.jp',
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/api\/hazard/, '/raster'),
  },
  '/api/shelters': {
    target: 'https://opendata.city.minato.tokyo.jp',
    changeOrigin: true,
    rewrite: () =>
      '/dataset/5ead16f9-7a78-4f9a-a08c-afb66ad06b07/resource/46bd922e-ae9c-49b9-991a-609df5cc726b/download/minatokushisetsujoho_hinanjyo.csv',
  },
  '/api/address': {
    target: 'https://msearch.gsi.go.jp',
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/api\/address/, '/address-search/AddressSearch'),
  },
};

export default defineConfig({
  plugins: [cesium()],
  build: { target: 'es2022' },
  server: { open: true, proxy },
  preview: { proxy },
});
