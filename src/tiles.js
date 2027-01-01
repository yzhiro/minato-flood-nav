// スマホ向けに道路網を小さな区画へ分け、必要な区画だけを読んで組み立てる
export const CELL = 0.01; // 1区画の大きさ（度）。約900m×1100m
const cellOf = (v) => Math.floor(v / CELL + 1e-9);
const key = (lon, lat) => `${cellOf(lon)}_${cellOf(lat)}`;

/** 道路網 → 区画ごとのデータ。座標は区画の隅からの差を100万分の1度で持つ */
export function splitRoads({ nodes, ways }) {
  const cells = new Map();
  for (const w of ways) {
    let run = null;
    for (let i = 1; i < w.length; i++) {
      const k = key(...nodes[w[i - 1]]);
      if (!cells.has(k)) cells.set(k, { ids: new Set(), ways: [] });
      const c = cells.get(k);
      if (run?.k !== k) { run = { k, way: [w[i - 1]] }; c.ways.push(run.way); }
      run.way.push(w[i]);
      c.ids.add(w[i - 1]).add(w[i]);
    }
  }
  const out = {};
  for (const [k, c] of cells) {
    const [ox, oy] = k.split('_').map((n) => Math.round(n * CELL * 1e6));
    const ids = [...c.ids];
    const local = new Map(ids.map((id, i) => [id, i]));
    out[k] = {
      o: [ox, oy],
      i: ids,
      n: ids.flatMap((id) => [Math.round(nodes[id][0] * 1e6) - ox, Math.round(nodes[id][1] * 1e6) - oy]),
      w: c.ways.map((way) => way.map((id) => local.get(id))),
    };
  }
  return out;
}

/** 複数の区画 → 1つの道路網。区画をまたぐ点は番号でつなぐ */
export function mergeCells(list) {
  const index = new Map();
  const nodes = [];
  const ways = [];
  for (const c of list) {
    const map = c.i.map((id, j) => {
      if (!index.has(id)) {
        index.set(id, nodes.length);
        nodes.push([(c.o[0] + c.n[2 * j]) / 1e6, (c.o[1] + c.n[2 * j + 1]) / 1e6]);
      }
      return index.get(id);
    });
    for (const w of c.w) ways.push(w.map((j) => map[j]));
  }
  return { nodes, ways };
}

export function cellsInBox([w, s, e, n]) {
  const out = [];
  for (let x = cellOf(w); x <= cellOf(e); x++) for (let y = cellOf(s); y <= cellOf(n); y++) out.push(`${x}_${y}`);
  return out;
}
