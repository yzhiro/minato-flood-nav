import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, toTilePixel, splitLine } from '../src/geo.js';
import { classify, depthNear, DEPTHS, NONE } from '../src/hazard.js';
import { toShelters } from '../src/shelters.js';
import { chooseShelters, floodedLength } from '../src/plan.js';

test('タイル番号（港区・ズーム13）', () => {
  const t = toTilePixel(139.757, 35.645, 13);
  assert.deepEqual([t.x, t.y], [7276, 3226]);
});
test('距離と経路の分割', () => {
  const d = distance({ lon: 139.75, lat: 35.65 }, { lon: 139.75, lat: 35.66 });
  assert.ok(Math.abs(d - 1112) < 2);
  const total = splitLine([[139.75, 35.65], [139.75, 35.66]]).reduce((s, x) => s + x.length, 0);
  assert.ok(Math.abs(total - d) < 0.01);
});
test('凡例の色の判定', () => {
  for (const d of DEPTHS) assert.equal(classify(...d.rgb, 255), d);
  assert.equal(classify(0, 0, 0, 0), NONE);
  assert.equal(classify(0, 0, 255, 255), null);
});
test('避難所CSV', () => {
  const s = toShelters('\uFEFFページタイトル,紹介文,所在地,緯度,経度\r\n"53.A小学校（区民避難所）","改行\nあり",芝1,35.65,139.75\r\n"B小学校(区民避難所)※⼯事中につき⼀部使⽤不可",,三田,35.64,139.74\r\nC園(福祉避難所),,芝,35.65,139.75\r\n');
  assert.equal(s.length, 2);
  assert.equal(s[0].name, 'A小学校');
  assert.equal(s[0].closed, false);
  assert.equal(s[1].name, 'B小学校');
  assert.equal(s[1].closed, true);
});
test('浸水区域内・不明・使用不可の避難所は候補にしない', () => {
  const o = { lon: 139.75, lat: 35.65 };
  const mk = (name, lat, depth, closed = false) => ({ name, lon: 139.75, lat, depth, closed });
  const r = chooseShelters(o, [mk('遠い', 35.66, NONE), mk('浸水', 35.651, DEPTHS[3]), mk('不明', 35.652, null), mk('工事', 35.6501, NONE, true)]);
  assert.deepEqual(r.candidates.map((s) => s.name), ['遠い']);
  assert.deepEqual(r.skipped.map((s) => s.name), ['浸水', '不明']);
});
test('経路の浸水区間', async () => {
  const line = [[139.75, 35.65], [139.75, 35.66]];
  const r = await floodedLength(line, async (p) => (p.lat < 35.655 ? DEPTHS[3] : NONE));
  assert.ok(Math.abs(r.deep - 556) < 20);
  assert.equal((await floodedLength(line, async () => null)).unknown, true);
});

test('先に勧める道：浸水の前は早く着く道、差が3分以内なら浸水を減らす道', async () => {
  const { firstRoute } = await import('../src/plan.js');
  const shortest = { duration: 480 };
  const near = { duration: 660 };
  const far = { duration: 2400 };
  assert.equal(firstRoute({ shortest, avoid: far }, 'before'), shortest);
  assert.equal(firstRoute({ shortest, avoid: near }, 'before'), near);
  assert.equal(firstRoute({ shortest, avoid: far }, 'during'), far);
  assert.equal(firstRoute({ shortest, avoid: null }, 'before'), shortest);
  assert.equal(firstRoute({ shortest: undefined }, 'during'), undefined);
});
test('避難先の印の周り約50mの浸水想定を見つける', async () => {
  const p = { lon: 139.736923, lat: 35.611416 };
  const east = (q) => (q.lon - p.lon) * 111320 * Math.cos((p.lat * Math.PI) / 180);
  const deep = DEPTHS[3];
  const run = (f) => depthNear('flood', p, 50, 5, async (k, q) => f(east(q)));
  assert.equal(await run((x) => (x < -18 ? deep : NONE)), deep); // 印の15m以内だけでは見落とす位置
  assert.equal(await run((x) => (x < -55 ? deep : NONE)), NONE);
  assert.equal(await run((x) => (x < -18 ? deep : x > 30 ? null : NONE)), deep);
  assert.equal(await run((x) => (x > 30 ? null : NONE)), null);
});
