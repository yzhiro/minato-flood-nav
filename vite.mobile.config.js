import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// スマホ版。3D用のCesiumを含めず、どこに置いても動く静的ファイルとして書き出す
export default defineConfig({
  root: fileURLToPath(new URL('./mobile', import.meta.url)),
  base: './',
  build: { outDir: '../dist-mobile', emptyOutDir: true, target: 'es2020' },
  server: {
    fs: { allow: ['..'] },
    // 直接つながらないときの予備（手元で試すときだけ）
    proxy: {
      '/api/hazard': { target: 'https://disaportaldata.gsi.go.jp', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/hazard/, '/raster') },
      '/api/address': { target: 'https://msearch.gsi.go.jp', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/address/, '/address-search/AddressSearch') },
    },
  },
});
