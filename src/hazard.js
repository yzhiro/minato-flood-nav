// 国の「重ねるハザードマップ」の画像タイルから、その地点の想定浸水深を読み取る
import { toTilePixel } from './geo.js';

export const HAZARDS = {
  flood: { label: '洪水', layer: '01_flood_l2_shinsuishin_data' },
  hightide: { label: '高潮', layer: '03_hightide_l2_shinsuishin_data' },
};
export const MAX_ZOOM = 17;
export const DIRECT = 'https://disaportaldata.gsi.go.jp/raster';
// 読み取りに使う配信元（先頭から試す）と細かさ。スマホ版は読み込む枚数を減らすため16にする
export const source = { bases: ['/api/hazard'], zoom: MAX_ZOOM };
export const tileUrl = (kind, base = source.bases[0]) => `${base}/${HAZARDS[kind].layer}/{z}/{x}/{y}.png`;

async function fetchTile(kind, x, y) {
  let error;
  for (const base of [...source.bases]) {
    try {
      const res = await fetch(tileUrl(kind, base).replace('{z}', source.zoom).replace('{x}', x).replace('{y}', y));
      // つながった配信元を次回から先に使う
      if (source.bases[0] !== base) source.bases = [base, ...source.bases.filter((b) => b !== base)];
      return res;
    } catch (e) {
      error = e;
    }
  }
  throw error;
}

// 公式凡例の色。maxは3D表示と警告に使う上限の深さ（m）
export const DEPTHS = [
  { rgb: [255, 255, 179], label: '0.3m未満', max: 0.3, rank: 1 },
  { rgb: [247, 245, 169], label: '0.5m未満', max: 0.5, rank: 1 },
  { rgb: [248, 225, 166], label: '0.5〜1m', max: 1, rank: 2 },
  { rgb: [255, 216, 192], label: '0.5〜3m', max: 3, rank: 2 },
  { rgb: [255, 183, 183], label: '3〜5m', max: 5, rank: 3 },
  { rgb: [255, 145, 145], label: '5〜10m', max: 10, rank: 4 },
  { rgb: [242, 133, 201], label: '10〜20m', max: 20, rank: 5 },
  { rgb: [220, 122, 220], label: '20m以上', max: 20, rank: 6 },
];
export const NONE = { label: '着色なし', max: 0, rank: 0 };

/** 色 → 浸水深の区分。凡例にない色はnull（不明）として返す */
export function classify(r, g, b, a) {
  if (a < 10) return NONE;
  let best = null;
  let bestD = Infinity;
  for (const d of DEPTHS) {
    const e = Math.hypot(r - d.rgb[0], g - d.rgb[1], b - d.rgb[2]);
    if (e < bestD) [best, bestD] = [d, e];
  }
  return bestD <= 12 ? best : null;
}

const cache = new Map();

async function loadTile(kind, x, y) {
  const res = await fetchTile(kind, x, y);
  if (res.status === 404) return 'empty'; // 想定区域が1つもないタイルは配信されない
  if (!res.ok) throw new Error(`浸水想定データ: ${res.status}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, 256, 256).data;
}

/** その地点の区分。取得失敗や凡例外の色はnull（不明） */
export async function depthAt(kind, { lon, lat }) {
  const { x, y, px, py } = toTilePixel(lon, lat, source.zoom);
  const key = `${kind}/${x}/${y}`;
  if (!cache.has(key)) {
    const p = loadTile(kind, x, y);
    cache.set(key, p);
    p.catch(() => cache.delete(key)); // 失敗は覚えず、次回やり直す
  }
  try {
    const data = await cache.get(key);
    if (data === 'empty') return NONE;
    const i = (py * 256 + px) * 4;
    return classify(data[i], data[i + 1], data[i + 2], data[i + 3]);
  } catch (e) {
    console.error(e);
    return null;
  }
}

/** 地点の周囲も含めた最大の区分（建物の中心だけ白抜きになる場合への備え） */
export async function depthAround(kind, p, r = 15) {
  const dLat = r / 111320;
  const dLon = dLat / Math.cos((p.lat * Math.PI) / 180);
  const pts = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const all = await Promise.all(
    pts.map(([a, b]) => depthAt(kind, { lon: p.lon + a * dLon, lat: p.lat + b * dLat }))
  );
  if (all.some((d) => d === null)) return null;
  return all.reduce((m, d) => (d.max > m.max ? d : m), NONE);
}

/**
 * 印の周り（半径r m）を約5m間隔で調べ、いちばん深い区分を返す。
 * 避難先は印が1点しかなく、敷地の端や入口の浸水を見落とすため。
 * 見つかれば、ほかに不明な点があってもそれを返す。見つからず不明な点があればnull
 */
export async function depthNear(kind, p, r = 50, step = 5, at = depthAt) {
  const mLat = 1 / 111320;
  const mLon = mLat / Math.cos((p.lat * Math.PI) / 180);
  const pts = [];
  for (let y = -r; y <= r; y += step) for (let x = -r; x <= r; x += step) {
    if (Math.hypot(x, y) <= r) pts.push({ lon: p.lon + x * mLon, lat: p.lat + y * mLat });
  }
  const all = await Promise.all(pts.map((q) => at(kind, q)));
  const worst = all.reduce((m, d) => (d && d.max > m.max ? d : m), NONE);
  return worst.rank || all.every(Boolean) ? worst : null;
}
