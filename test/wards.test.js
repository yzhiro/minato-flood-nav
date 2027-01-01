import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WARDS, AREA, wardAt, wardInfo, pickAddresses, inNamedWard } from '../src/wards.js';
import { toGsiShelters, mergeKinds, combine, fits } from '../src/gsi-shelters.js';

const { areas } = JSON.parse(readFileSync(new URL('../data/wards.json', import.meta.url), 'utf8'));
const at = (lon, lat) => wardAt({ lon, lat }, areas);

test('地点から区を判定する', () => {
  const cases = [['港区', 139.7715, 35.6257], ['港区', 139.7387, 35.6285], ['江東区', 139.7925, 35.6345], ['江東区', 139.7812, 35.619], ['品川区', 139.7158, 35.634],
    ['品川区', 139.753, 35.5985], ['千代田区', 139.7671, 35.6812], ['中央区', 139.784, 35.6545], ['新宿区', 139.7006, 35.6896], ['渋谷区', 139.7016, 35.658], ['台東区', 139.7967, 35.7119]];
  for (const [name, lon, lat] of cases) assert.equal(at(lon, lat), name);
  assert.equal(wardInfo('台東区'), null);
  assert.equal(at(135.5, 34.7), null);
});
test('対象範囲が7区をすべて含む', () => {
  for (const w of WARDS) for (const [lon, lat] of areas.find((a) => a.name === w.name).rings.flat()) {
    assert.ok(lon >= AREA.west && lon <= AREA.east && lat >= AREA.south && lat <= AREA.north, w.name);
  }
});
test('住所検索は東京都の対象の区だけを選ぶ', () => {
  const f = (title, lon, lat) => ({ geometry: { coordinates: [lon, lat] }, properties: { title } });
  const hits = pickAddresses([f('愛知県名古屋市港区港町', 136.88, 35.1), f('長野県飯田市銀座四丁目', 137.8, 35.5), f('東京都中央区銀座四丁目', 139.766251, 35.671169), f('東京都中央区銀座五丁目', 139.764, 35.671), f('東京都台東区浅草', 139.7967, 35.7119)], areas);
  assert.deepEqual(hits.map((h) => h.title), ['東京都中央区銀座四丁目']);
});

const geo = (name, address, lon, lat, extra = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { name, address, ...extra } });
const fc = (...features) => ({ type: 'FeatureCollection', features });
test('指定緊急避難場所：災害の種類と区で絞る', () => {
  const json = fc(geo('A小学校', '東京都江東区豊洲', 139.7962, 35.6549, { disaster1: 1 }), geo('地震だけ', '東京都江東区豊洲', 139.797, 35.655, { disaster1: '' }),
    geo('対象外の区', '東京都台東区浅草', 139.7967, 35.7119), geo('場所が食い違う', '東京都渋谷区', 139.7962, 35.6549), geo('⼯事中の学校（⼯事中）', '東京都江東区豊洲', 139.7965, 35.655));
  const list = toGsiShelters(json, 'flood', areas);
  assert.deepEqual(list.map((s) => s.name), ['A小学校', '工事中の学校(工事中)']);
  assert.deepEqual(list.map((s) => s.closed), [false, true]);
});
test('項目名が変わったら止める', () => {
  assert.throws(() => toGsiShelters(fc({ type: 'Feature', geometry: { type: 'Point', coordinates: [139.79, 35.65] }, properties: { foo: 'x' } }), 'flood', areas), /foo/);
  assert.throws(() => toGsiShelters({ a: 1 }, 'flood', areas));
});
test('洪水用と高潮用をまとめ、港区は区民避難所を使う', () => {
  const s = (name, ward) => ({ name, ward, address: '', lat: 35.65, lon: 139.79, closed: false });
  const list = mergeKinds({ flood: [s('A', '江東区'), s('B', '江東区'), s('M', '港区')], hightide: [s('A', '江東区')] });
  assert.deepEqual(list.find((x) => x.name === 'A').kinds, ['flood', 'hightide']);
  const all = combine({ date: 'd', list: [{ name: '芝小学校', lat: 35.6, lon: 139.7 }] }, { date: 'e', list });
  assert.deepEqual(all.list.map((x) => x.name), ['芝小学校', 'A', 'B']);
  assert.equal(fits(combine({ date: 'd', list: [{ name: '芝小学校' }] }, null).list[0], 'hightide'), true); // 国のデータがないとき
  assert.equal(fits(all.list[2], 'hightide'), false);
  assert.equal(combine({ date: 'd', list: [] }, null).sources.length, 1);
});
test('港区の区民避難所は、国のデータの災害の種類に合わせる', () => {
  const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
  const { list } = combine(read('shelters.json'), read('gsi-shelters.json'));
  const kinds = (n) => list.find((s) => s.ward === '港区' && (s.name === n || (s.name.includes(n) && n !== '麻布いきいきプラザ'))).kinds;
  assert.deepEqual(kinds('芝浦港南区民センター'), ['flood', 'hightide']);
  assert.deepEqual(kinds('サン・サン赤坂'), ['hightide']);
  assert.deepEqual(kinds('芝小学校'), ['flood', 'hightide']);
  assert.deepEqual(kinds('笄小学校'), ['flood', 'hightide']);
  assert.deepEqual(kinds('旧三光小学校'), ['flood', 'hightide']);
  for (const n of ['エコプラザ', '東町小学校', '麻布いきいきプラザ', '芝浜小学校', 'みなとパーク芝浦', '生涯学習センター']) assert.deepEqual(kinds(n), [], n);
});
test('新宿区・渋谷区は区の一覧で補い、国のデータがあればそちらを使う', () => {
  const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
  const local = read('ward-shelters.json');
  const { list, sources } = combine(read('shelters.json'), read('gsi-shelters.json'), local);
  const of = (w, k) => list.filter((s) => s.ward === w && fits(s, k));
  assert.equal(of('新宿区', 'flood').length, 31);
  assert.equal(of('渋谷区', 'flood').length, 20);
  assert.equal(of('新宿区', 'hightide').length, 0);
  assert.equal(sources[of('渋谷区', 'flood')[0].type].type, '洪水ハザードマップの避難所');
  for (const s of [...of('新宿区', 'flood'), ...of('渋谷区', 'flood')]) assert.equal(at(s.lon, s.lat), s.ward, s.name);
  // 地震用だけの施設、浸水予想区域内や閉鎖中の施設を含めない
  for (const n of ['市谷小学校', '戸山小学校', '鉢山中学校', '中幡小学校', '神南小学校', '代々木中学校']) assert.ok(!list.some((s) => s.name === n), n);
  const gsi = { date: 'd', list: [{ ward: '新宿区', name: 'X', lat: 35.69, lon: 139.7, kinds: ['flood'] }] };
  assert.deepEqual(combine({ date: 'd', list: [] }, gsi, local).list.filter((s) => s.ward === '新宿区').map((s) => s.name), ['X']);
});

test('区境のすぐ近くの住所は、住所に書かれた区として扱う', () => {
  const f = (title, lon, lat) => ({ properties: { title }, geometry: { coordinates: [lon, lat] } });
  // 簡略化した境界線では、隣の千代田区に十数m入ってしまう実在の位置
  const [hit] = pickAddresses([f('東京都中央区日本橋馬喰町二丁目４番５号', 139.78183, 35.695835)], areas);
  assert.equal(hit?.ward, '中央区');
  assert.equal(at(139.78183, 35.695835), '千代田区');
  // 遠く離れた位置は、住所の区が書いてあっても使わない
  assert.equal(inNamedWard({ lon: 139.7671, lat: 35.6812 }, '渋谷区', areas), false);
});
