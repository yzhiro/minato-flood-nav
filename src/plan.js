import { distance, splitLine } from './geo.js';

/** 使える避難所を近い順に。想定浸水区域内と、浸水深が不明な避難所は候補から外す */
export function chooseShelters(origin, shelters, n = 3) {
  const near = shelters
    .filter((s) => !s.closed)
    .map((s) => ({ ...s, direct: distance(origin, s) }))
    .sort((a, b) => a.direct - b.direct);
  const ok = near.filter((s) => s.depth && s.depth.rank === 0);
  const limit = ok[0]?.direct ?? Infinity;
  return {
    candidates: ok.slice(0, n),
    skipped: near.filter((s) => s.direct < limit && !ok.includes(s)).slice(0, 3),
  };
}

/** 経路のうち浸水想定に入る長さ（m）。1か所でも読めなければunknown */
export async function floodedLength(coords, depthFn) {
  const segs = splitLine(coords);
  const depths = await Promise.all(segs.map(depthFn));
  let wet = 0;
  let deep = 0;
  let unknown = false;
  const parts = []; // 地図の色分け用。浸水区間と、それ以外に分けた線
  depths.forEach((d, i) => {
    const wetPart = !d || d.rank >= 1;
    const last = parts.at(-1);
    if (last?.wet === wetPart) last.coords.push(segs[i].to);
    else parts.push({ wet: wetPart, coords: [segs[i].from, segs[i].to] });
    if (!d) unknown = true;
    else {
      if (d.rank >= 1) wet += segs[i].length;
      if (d.rank >= 2) deep += segs[i].length;
    }
  });
  return { wet, deep, unknown, parts };
}

export const SMALL_DETOUR = 180; // 秒。この差までなら、浸水の前でも浸水を減らす道を勧める

/** 先に勧める道。浸水の前（before）は早く着く道、それ以外は浸水を減らす道 */
export function firstRoute({ shortest, avoid }, when) {
  if (!avoid) return shortest;
  return when === 'before' && avoid.duration - shortest.duration > SMALL_DETOUR ? shortest : avoid;
}
