// 区の境界を、判定に使う小さなデータ（data/wards.json）にする。境界が変わったときだけ実行する
import { writeFile } from 'node:fs/promises';
import { WARDS } from '../src/wards.js';

const BASE = process.env.WARDS_BASE ?? 'https://raw.githubusercontent.com/geolonia/japanese-admins/master/docs/13';
// 対象外の区。「どの区にあるか」を正しく伝えるために、隣の区も持っておく
const AROUND = { 13105: '文京区', 13106: '台東区', 13107: '墨田区', 13110: '目黒区', 13111: '大田区', 13112: '世田谷区', 13114: '中野区', 13115: '杉並区', 13116: '豊島区', 13117: '北区', 13123: '江戸川区' };

const M = 111195;
/** 形を保って点を減らす（ダグラス・ポイカー法）。tolはずれの上限（m） */
function simplify(ring, tol) {
  const k = Math.cos((35.65 * Math.PI) / 180);
  const keep = new Uint8Array(ring.length);
  const mid = ring.length >> 1;
  keep[0] = keep[mid] = keep[ring.length - 1] = 1;
  const stack = [[0, mid], [mid, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1;
    let max = tol;
    for (let i = a + 1; i < b; i++) {
      const [dx, dy] = [(ring[b][0] - ring[a][0]) * k, ring[b][1] - ring[a][1]];
      const [px, py] = [(ring[i][0] - ring[a][0]) * k, ring[i][1] - ring[a][1]];
      const l = dx * dx + dy * dy;
      const t = l ? Math.max(0, Math.min(1, (px * dx + py * dy) / l)) : 0;
      const d = Math.hypot(px - dx * t, py - dy * t) * M;
      if (d > max) [far, max] = [i, d];
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return ring.filter((_, i) => keep[i]).map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);
}

const list = [...WARDS.map((w) => [w.code, w.name, 4]), ...Object.entries(AROUND).map(([c, n]) => [c, n, 15])];
const areas = [];
for (const [code, name, tol] of list) {
  const res = await fetch(`${BASE}/${code}.json`, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const json = await res.json();
  if (!json.features.every((f) => f.properties.name === `東京都${name}`)) throw new Error(`${name}: 名前が一致しません`);
  const rings = json.features.flatMap((f) => f.geometry.coordinates).map((r) => simplify(r, tol)).filter((r) => r.length >= 4);
  areas.push({ name, rings });
  console.log(name, rings.length, rings.flat().length);
}
await writeFile(new URL('../data/wards.json', import.meta.url), `${JSON.stringify({ asOf: '2026-01-01', areas })}\n`);
