// 7区の道路データを、範囲を12に分けてOpenStreetMapから順番に取得する（スマホ版用）
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { compactRoads, isWalkable } from '../src/roads.js';
import { AREA } from '../src/wards.js';

const SERVERS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.osm.jp/api/interpreter',
];
const PAUSE = Number(process.env.PAUSE_MS ?? 5000); // 公開サーバーに続けて負担をかけない
const [COLS, ROWS, PAD] = [4, 3, 0.008]; // PADは区の外へ少し回り道できるように広げる幅
const out = new URL('../public/data/roads-wards.json', import.meta.url);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const [w, s, e, n] = [AREA.west - PAD, AREA.south - PAD, AREA.east + PAD, AREA.north + PAD];
const boxes = [];
for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
  boxes.push([s + ((n - s) * y) / ROWS, w + ((e - w) * x) / COLS, s + ((n - s) * (y + 1)) / ROWS, w + ((e - w) * (x + 1)) / COLS].map((v) => v.toFixed(4)));
}

async function getBox(box) {
  const query = `[out:json][timeout:60];way[highway](${box});out geom;`;
  for (let round = 1; round <= 3; round++) {
    for (const url of SERVERS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'User-Agent': 'toshin-flood-nav/0.4', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.timeout(75000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = JSON.parse(await res.text());
        if (json.remark) throw new Error(json.remark);
        if (!Array.isArray(json.elements)) throw new Error('応答の形式が違います');
        return json.elements;
      } catch (err) {
        console.log(`  ${new URL(url).host}: ${err.message}`);
      }
      await wait(PAUSE);
    }
    if (round < 3) await wait(PAUSE * 4);
  }
  return null;
}

const ways = new Map(); // 範囲の境目の道は両方に入るため、番号で重複を除く
for (const [i, box] of boxes.entries()) {
  const got = await getBox(box);
  if (!got) {
    // 一部が欠けた道路網では、存在する道を「ない」と扱って誤った案内になるため、全体を中止する
    console.log(`道路データの${i + 1}番目の範囲を取得できないため、中止します。前回のデータはそのまま残ります。`);
    process.exit(1);
  }
  for (const el of got) if (el.type === 'way' && isWalkable(el.tags)) ways.set(el.id, el);
  console.log(`道路データ ${i + 1}/${boxes.length}（のべ${ways.size}本）`);
  if (i < boxes.length - 1) await wait(PAUSE);
}
const roads = compactRoads({ elements: [...ways.values()] });
if (roads.ways.length < Number(process.env.MIN_WAYS ?? 60000)) {
  console.log(`道路の数が少なすぎるため、保存しません（${roads.ways.length}本）`);
  process.exit(1);
}
await mkdir(new URL('.', out), { recursive: true });
const tmp = new URL('roads-wards.json.tmp', out);
await writeFile(tmp, JSON.stringify(roads));
await rename(tmp, out);
console.log(`保存しました（道路 ${roads.ways.length}本）`);
