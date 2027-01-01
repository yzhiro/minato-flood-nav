// 対象の区と、地点がどの区にあるかの判定
import { distance } from './geo.js';

// enは区の英語の防災ページ。確認できた区だけに入れる
export const WARDS = [
  { code: '13103', name: '港区', url: 'https://www.city.minato.tokyo.jp/', en: 'https://www.city.minato.tokyo.jp/easyjp/en/accidentanddisaster/disasterprevention/disasterinformation.html' },
  { code: '13101', name: '千代田区', url: 'https://www.city.chiyoda.lg.jp/' },
  { code: '13102', name: '中央区', url: 'https://www.city.chuo.lg.jp/' },
  { code: '13104', name: '新宿区', url: 'https://www.city.shinjuku.lg.jp/', en: 'https://www.foreign.city.shinjuku.lg.jp/en/category/kurashi/bosai/bosai-bosai/' },
  // 浸水が長く続く想定の地域が広く、近くの施設への避難が孤立につながるため、ルートは案内しない
  { code: '13108', name: '江東区', url: 'https://www.city.koto.lg.jp/', guide: 'https://www.city.koto.lg.jp/470601/20200701.html',
    guideEn: { flood: 'https://www.city.koto.lg.jp/470601/documents/hm_flood_english.pdf', hightide: 'https://www.city.koto.lg.jp/470601/documents/hm_stormsurge_english.pdf' } },
  { code: '13109', name: '品川区', url: 'https://www.city.shinagawa.tokyo.jp/' },
  { code: '13113', name: '渋谷区', url: 'https://www.city.shibuya.tokyo.jp/' },
];
export const wardInfo = (name) => WARDS.find((w) => w.name === name) ?? null;

// 7区をちょうど囲む範囲
export const AREA = { west: 139.66, south: 35.583, east: 139.85, north: 35.731 };

const inRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};

/** 点から線分までのおおよその距離（m） */
function toSegment(p, [ax, ay], [bx, by]) {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const [px, py, qx, qy] = [(p.lon - ax) * k, p.lat - ay, (bx - ax) * k, by - ay];
  const len = qx * qx + qy * qy;
  const t = len ? Math.max(0, Math.min(1, (px * qx + py * qy) / len)) : 0;
  return distance(p, { lon: ax + (bx - ax) * t, lat: ay + (by - ay) * t });
}

/**
 * 地点のある区の名前。areasは [{name, rings}]（対象外の周辺の区も含む）。
 * 橋や運河の上などどの区にも入らない地点は、near(m)以内でいちばん近い区とみなす
 */
export function wardAt(p, areas, near = 300) {
  for (const a of areas) {
    // 穴の中は外とみなすため、輪の内側に入った回数の偶奇で判定する
    if (a.rings.filter((r) => inRing(p.lon, p.lat, r)).length % 2) return a.name;
  }
  let best = null;
  let bestD = near;
  for (const a of areas) for (const r of a.rings) for (let i = 1; i < r.length; i++) {
    const d = toSegment(p, r[i - 1], r[i]);
    if (d < bestD) [best, bestD] = [a.name, d];
  }
  return best;
}

/** 住所に書かれた区と位置が合うか。境界線は簡略化してあり十数mずれるため、区の外でもnear(m)以内なら合うとみなす */
export const inNamedWard = (p, name, areas, near = 50) => wardAt(p, areas.filter((a) => a.name === name), near) === name;

/** 住所検索の結果から、対象の区のものだけを区ごとに1件ずつ選ぶ */
export function pickAddresses(features, areas) {
  const out = new Map();
  for (const f of features) {
    const title = f.properties?.title ?? '';
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const named = WARDS.find((w) => title.startsWith(`東京都${w.name}`));
    if (!named || out.has(named.name)) continue;
    if (!inNamedWard({ lon, lat }, named.name, areas)) continue;
    out.set(named.name, { lon, lat, title, ward: named.name });
  }
  return [...out.values()];
}
