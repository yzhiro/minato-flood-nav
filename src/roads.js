// OpenStreetMapの道路網の上で、最短ルートと浸水を避けるルートを計算する
import { distance, splitLine } from './geo.js';
import { floodedLength } from './plan.js';

const WALK_SPEED = 1.2; // m/秒（時速約4.3km）
const SNAP_LIMIT = 200; // 道路までこれより遠い地点は対象外（m）

// 1m歩く負担の重み。浸水0.5m未満は3倍、0.5m以上と不明は12倍の距離として扱う
export const WEIGHT = { dry: 1, shallow: 3, deep: 12 };

const SKIP = new Set(['motorway', 'motorway_link', 'construction', 'proposed', 'raceway', 'bus_guideway', 'busway', 'elevator', 'corridor', 'platform', 'abandoned', 'razed']);

/** 徒歩で使う道か。地下道は浸水時に危険なので使わない */
export function isWalkable(t = {}) {
  if (!t.highway || SKIP.has(t.highway) || t.area === 'yes') return false;
  const foot = ['yes', 'designated', 'permissive'].includes(t.foot);
  if (['no', 'private', 'use_sidepath'].includes(t.foot)) return false;
  if (['no', 'private'].includes(t.access) && !foot) return false;
  if (t.motorroad === 'yes') return false;
  if (t.tunnel && !['no', 'building_passage'].includes(t.tunnel)) return false;
  if (parseFloat(t.layer) < 0 || t.indoor === 'yes') return false;
  return true;
}

/** Overpass APIの応答 → 保存用の小さな形式 */
export function compactRoads(json) {
  const index = new Map();
  const nodes = [];
  const ways = [];
  for (const w of json.elements ?? []) {
    if (w.type !== 'way' || !w.geometry || !isWalkable(w.tags)) continue;
    let run = [];
    w.nodes.forEach((id, i) => {
      const g = w.geometry[i];
      if (!g) { if (run.length > 1) ways.push(run); run = []; return; }
      if (!index.has(id)) { index.set(id, nodes.length); nodes.push([g.lon, g.lat]); }
      run.push(index.get(id));
    });
    if (run.length > 1) ways.push(run);
  }
  return { created: new Date().toISOString().slice(0, 10), nodes, ways };
}

export function buildGraph({ nodes, ways }) {
  const adj = nodes.map(() => []);
  const edges = [];
  for (const w of ways) {
    for (let i = 1; i < w.length; i++) {
      const [a, b] = [w[i - 1], w[i]];
      if (a === b) continue;
      const e = edges.length;
      edges.push({ a, b, len: distance({ lon: nodes[a][0], lat: nodes[a][1] }, { lon: nodes[b][0], lat: nodes[b][1] }) });
      adj[a].push(e);
      adj[b].push(e);
    }
  }
  // つながっている道路のかたまりに番号を振る（孤立した道に吸着しないため）
  const comp = new Int32Array(nodes.length).fill(-1);
  const size = [];
  for (let s = 0; s < nodes.length; s++) {
    if (comp[s] >= 0) continue;
    const id = size.length;
    const stack = [s];
    comp[s] = id;
    let n = 0;
    while (stack.length) {
      const u = stack.pop();
      n++;
      for (const e of adj[u]) {
        const v = edges[e].a === u ? edges[e].b : edges[e].a;
        if (comp[v] < 0) { comp[v] = id; stack.push(v); }
      }
    }
    size.push(n);
  }
  const main = size.indexOf(Math.max(...size, 0));
  return { nodes, adj, edges, comp, main, rated: {} };
}

export function nearestNode(g, p) {
  let best = -1;
  let bestD = SNAP_LIMIT;
  const k = Math.cos((p.lat * Math.PI) / 180);
  g.nodes.forEach(([lon, lat], i) => {
    if (g.comp[i] !== g.main) return;
    const d = Math.hypot((lon - p.lon) * k, lat - p.lat) * 111195;
    if (d < bestD) [best, bestD] = [i, d];
  });
  return best;
}

/** 始点から全地点への最小費用（ダイクストラ法） */
export function dijkstra(g, start, cost) {
  const dist = new Map([[start, 0]]);
  const prev = new Map();
  const done = new Set();
  const heap = [[0, start]];
  const push = (x) => {
    let i = heap.push(x) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        let m = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (done.has(u)) continue;
    done.add(u);
    for (const e of g.adj[u]) {
      const c = cost(e);
      if (!Number.isFinite(c)) continue;
      const v = g.edges[e].a === u ? g.edges[e].b : g.edges[e].a;
      if (d + c < (dist.get(v) ?? Infinity)) {
        dist.set(v, d + c);
        prev.set(v, u);
        push([d + c, v]);
      }
    }
  }
  return { dist, prev };
}

/** 経路を探す範囲 [西, 南, 東, 北]。全地点を囲み、回り道のぶん広げる */
export function routeBox(pts, margin = 400) {
  const mLat = margin / 111195;
  const mLon = mLat / Math.cos((pts[0].lat * Math.PI) / 180);
  return [
    Math.min(...pts.map((p) => p.lon)) - mLon, Math.min(...pts.map((p) => p.lat)) - mLat,
    Math.max(...pts.map((p) => p.lon)) + mLon, Math.max(...pts.map((p) => p.lat)) + mLat,
  ];
}

/** 出発地から複数の避難所へ、最短と浸水回避の2通りを求める */
export async function planRoutes(g, origin, targets, kind, depthFn, margin = 400) {
  const start = nearestNode(g, origin);
  const ends = targets.map((t) => nearestNode(g, t));
  if (start < 0) return targets.map(() => null);

  const box = routeBox([origin, ...targets], margin);
  const inside = ([lon, lat]) => lon >= box[0] && lat >= box[1] && lon <= box[2] && lat <= box[3];

  // 範囲内の道だけ浸水深を調べる。取得に失敗した（不明の）道は次回調べ直す
  const rated = (g.rated[kind] ??= new Map());
  const use = new Set();
  await Promise.all(
    g.edges.map(async (e, i) => {
      const [a, b] = [g.nodes[e.a], g.nodes[e.b]];
      if (!inside(a) || !inside(b)) return;
      use.add(i);
      if (rated.get(i)?.final) return;
      const segs = splitLine([a, b]);
      const ds = await Promise.all(segs.map(depthFn));
      const cost = ds.reduce(
        (s, d, j) => s + segs[j].length * (!d || d.rank >= 2 ? WEIGHT.deep : d.rank === 1 ? WEIGHT.shallow : WEIGHT.dry), 0);
      rated.set(i, { cost, final: ds.every(Boolean) });
    })
  );

  const trees = {
    shortest: dijkstra(g, start, (e) => (use.has(e) ? g.edges[e].len : Infinity)),
    avoid: dijkstra(g, start, (e) => (use.has(e) ? rated.get(e).cost : Infinity)),
  };
  const trace = async (tree, t, end) => {
    if (end < 0 || !tree.dist.has(end)) return null;
    const path = [end];
    while (path[0] !== start) path.unshift(tree.prev.get(path[0]));
    const coords = [[origin.lon, origin.lat], ...path.map((i) => g.nodes[i]), [t.lon, t.lat]];
    const flood = await floodedLength(coords, depthFn);
    const len = splitLine(coords).reduce((s, x) => s + x.length, 0);
    return { coords, distance: len, duration: len / WALK_SPEED, flood, burden: tree.dist.get(end) };
  };
  return Promise.all(
    targets.map(async (t, i) => {
      const [shortest, avoid] = await Promise.all([trace(trees.shortest, t, ends[i]), trace(trees.avoid, t, ends[i])]);
      if (!shortest || !avoid) return null;
      const s = shortest.flood;
      const a = avoid.flood;
      // 実際に浸水区間が減るときだけ、別ルートとして見せる
      const better = !a.unknown && !s.unknown && (s.deep - a.deep >= 10 || (a.deep <= s.deep && s.wet - a.wet >= 10));
      return { shortest, avoid: better ? avoid : null, burden: avoid.burden };
    })
  );
}

export async function loadGraph() {
  const res = await fetch('/data/roads.json');
  // 未取得のとき、開発サーバーはHTMLを返す
  if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return null;
  return buildGraph(await res.json());
}
