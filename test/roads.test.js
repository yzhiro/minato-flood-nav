import test from 'node:test';
import assert from 'node:assert/strict';
import { isWalkable, compactRoads, buildGraph, planRoutes, dijkstra } from '../src/roads.js';
import { NONE, DEPTHS } from '../src/hazard.js';
import { routeNotes } from '../src/text.js';

// 5x5の格子状の街（約100m間隔）
function grid() {
  const el = [];
  const id = (x, y) => y * 5 + x + 1;
  const g = (x, y) => ({ lon: 139.74 + x * 0.0011, lat: 35.64 + y * 0.0009 });
  let w = 100;
  for (let a = 0; a < 5; a++) {
    const r = [0, 1, 2, 3, 4];
    el.push({ type: 'way', id: w++, tags: { highway: 'residential' }, nodes: r.map((x) => id(x, a)), geometry: r.map((x) => g(x, a)) });
    el.push({ type: 'way', id: w++, tags: { highway: 'footway' }, nodes: r.map((y) => id(a, y)), geometry: r.map((y) => g(a, y)) });
  }
  return { json: { elements: el }, g };
}
const { json, g } = grid();
const origin = g(0, 0);
const target = { name: 'T', ...g(4, 0) };
const deep = DEPTHS[3];

test('歩ける道の判定', () => {
  assert.equal(isWalkable({ highway: 'residential' }), true);
  assert.equal(isWalkable({ highway: 'motorway' }), false);
  assert.equal(isWalkable({ highway: 'footway', tunnel: 'yes' }), false);
  assert.equal(isWalkable({ highway: 'footway', layer: '-1' }), false);
  assert.equal(isWalkable({ highway: 'service', access: 'private' }), false);
});
test('浸水した通りを迂回し、最短は直進する', async () => {
  const graph = buildGraph(compactRoads(json));
  const flooded = async (p) => (p.lat < 35.6403 && p.lon > 139.7405 && p.lon < 139.7439 ? deep : NONE);
  const [r] = await planRoutes(graph, origin, [target], 'flood', flooded);
  assert.ok(r.shortest.flood.deep > 250);
  assert.ok(r.avoid.flood.deep < 20);
  assert.ok(r.avoid.distance > r.shortest.distance);
  assert.ok(r.avoid.flood.parts.length >= 1);
});
test('浅い浸水は3.5倍まで許し、ゆっくり歩く人は避ける', async () => {
  const graph = buildGraph(compactRoads(json));
  // いちばん南の通りの約40mだけが浅く浸水
  const shallow = async (p) => (p.lat < 35.64005 && p.lon > 139.7413 && p.lon < 139.7417 ? DEPTHS[1] : NONE);
  const [n] = await planRoutes(graph, origin, [target], 'a', shallow);
  const [s] = await planRoutes(graph, origin, [target], 'a', shallow, { slow: true });
  assert.ok(n.shortest.flood.wet > 1);
  assert.ok(s.avoid && s.avoid.flood.wet < 1);
  if (n.avoid) assert.ok(n.avoid.distance <= s.avoid.distance + 1);
});
test('ゆっくり歩く人でも、浅い道を減らすために深い道を通らない', async () => {
  const graph = buildGraph(compactRoads(json));
  // 南の通りは約20mだけ深く、ほかの東西の道は全体が浅く浸水
  const mix = async (p) => (p.lat < 35.64005 ? (p.lon > 139.7419 && p.lon < 139.7421 ? deep : NONE) : DEPTHS[1]);
  const [n] = await planRoutes(graph, origin, [target], 'flood', mix);
  const [s] = await planRoutes(graph, origin, [target], 'flood', mix, { slow: true });
  assert.ok(n.avoid.flood.deep < 1);
  assert.ok(s.avoid.flood.deep < 1);
});
test('0.5m以上は、長い迂回でも通らない', async () => {
  const graph = buildGraph(compactRoads(json));
  // 中央の縦の帯が深く浸水し、いちばん北の通りだけ通れる
  const wall = async (p) => (p.lon > 139.7419 && p.lon < 139.7425 && p.lat < 35.6434 ? deep : NONE);
  const [r] = await planRoutes(graph, origin, [target], 'flood', wall);
  assert.ok(r.shortest.flood.deep > 1);
  assert.ok(r.avoid.flood.deep < 1);
  assert.ok(r.avoid.distance > r.shortest.distance * 2);
  assert.equal(routeNotes(r.avoid, r.shortest).length, 1); // 遠回りの注意
  assert.match(routeNotes(r.shortest, r.avoid)[0], /徒歩では危険/);
});
test('全面が浸水していれば、避けるルートは出さない', async () => {
  const [r] = await planRoutes(buildGraph(compactRoads(json)), origin, [target], 'flood', async () => deep);
  assert.equal(r.avoid, null);
});
test('浸水深が不明なら、避けられるとは言わない', async () => {
  const [r] = await planRoutes(buildGraph(compactRoads(json)), origin, [target], 'flood', async () => null);
  assert.equal(r.avoid, null);
  assert.equal(r.shortest.flood.unknown, true);
});
test('道路から遠い地点は経路なし', async () => {
  const [r] = await planRoutes(buildGraph(compactRoads(json)), { lon: 139.73, lat: 35.64 }, [target], 'flood', async () => NONE);
  assert.equal(r, null);
});
test('ダイクストラ法が総当たりと一致する', () => {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const nodes = Array.from({ length: 40 }, () => [139.74 + rnd() * 0.01, 35.64 + rnd() * 0.01]);
  const ways = Array.from({ length: 90 }, () => [Math.floor(rnd() * 40), Math.floor(rnd() * 40)]);
  const G = buildGraph({ nodes, ways });
  const c = G.edges.map(() => 1 + rnd() * 9);
  const bf = Array(40).fill(Infinity);
  bf[0] = 0;
  for (let k = 0; k < 40; k++) G.edges.forEach((e, i) => { bf[e.b] = Math.min(bf[e.b], bf[e.a] + c[i]); bf[e.a] = Math.min(bf[e.a], bf[e.b] + c[i]); });
  const { dist } = dijkstra(G, 0, (e) => c[e]);
  bf.forEach((d, i) => assert.ok(d === Infinity ? !dist.has(i) : Math.abs(d - dist.get(i)) < 1e-9));
});

import { splitRoads, mergeCells, cellsInBox } from '../src/tiles.js';
test('道路を区画に分けて戻しても、経路が変わらない', async () => {
  const roads = compactRoads(json);
  // 区画の境目をまたぐようにずらす
  const moved = { ...roads, nodes: roads.nodes.map(([x, y]) => [x + 0.0079, y + 0.0085]) };
  const cells = splitRoads(moved);
  assert.ok(Object.keys(cells).length >= 4);
  const back = buildGraph(mergeCells(Object.values(cells)));
  const orig = buildGraph(moved);
  assert.equal(back.nodes.length, orig.nodes.length);
  assert.equal(back.edges.length, orig.edges.length);
  const sh = (p) => ({ lon: p.lon + 0.0079, lat: p.lat + 0.0085 });
  const a = await planRoutes(orig, sh(origin), [sh(g(4, 3))], 'flood', async () => NONE);
  const b = await planRoutes(back, sh(origin), [sh(g(4, 3))], 'flood', async () => NONE);
  assert.ok(Math.abs(a[0].shortest.distance - b[0].shortest.distance) < 1);
  const all = cellsInBox([139.747, 35.648, 139.753, 35.653]);
  assert.ok(Object.keys(cells).every((k) => all.includes(k)));
});
