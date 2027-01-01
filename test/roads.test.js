import test from 'node:test';
import assert from 'node:assert/strict';
import { isWalkable, compactRoads, buildGraph, planRoutes, dijkstra } from '../src/roads.js';
import { NONE, DEPTHS } from '../src/hazard.js';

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
