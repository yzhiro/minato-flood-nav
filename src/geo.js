// 距離・タイル座標などの計算（Cesiumに依存しない）
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function distance(a, b) {
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 緯度経度 → タイル番号とタイル内ピクセル（256px） */
export function toTilePixel(lon, lat, z) {
  const n = 2 ** z;
  const fx = ((lon + 180) / 360) * n;
  const fy = ((1 - Math.asinh(Math.tan(rad(lat))) / Math.PI) / 2) * n;
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  return { x, y, px: Math.floor((fx - x) * 256), py: Math.floor((fy - y) * 256) };
}

/** 経路を約stepメートルごとの区間に分け、中点と長さを返す */
export function splitLine(coords, step = 15) {
  const out = [];
  for (let i = 1; i < coords.length; i++) {
    const a = { lon: coords[i - 1][0], lat: coords[i - 1][1] };
    const b = { lon: coords[i][0], lat: coords[i][1] };
    const d = distance(a, b);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      out.push({ lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t, length: d / n,
        from: [a.lon + (b.lon - a.lon) * (k / n), a.lat + (b.lat - a.lat) * (k / n)],
        to: [a.lon + (b.lon - a.lon) * ((k + 1) / n), a.lat + (b.lat - a.lat) * ((k + 1) / n)] });
    }
  }
  return out;
}

// 港区をおおまかに囲む範囲
export const MINATO = { west: 139.705, south: 35.615, east: 139.79, north: 35.685 };
export const inMinatoArea = ({ lon, lat }) =>
  lon >= MINATO.west && lon <= MINATO.east && lat >= MINATO.south && lat <= MINATO.north;
