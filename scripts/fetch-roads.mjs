// 港区周辺の道路データをOpenStreetMapから一度だけ取得し、public/data/roads.json に保存する
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { compactRoads } from '../src/roads.js';

const SERVERS = (process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.osm.jp/api/interpreter',
]);
const query = '[out:json][timeout:50];way[highway](35.610,139.700,35.690,139.795);out geom;';
const out = new URL('../public/data/roads.json', import.meta.url);

let saved = false;
for (let round = 1; round <= 2 && !saved; round++) {
  for (const url of SERVERS) {
    console.log(`道路データを取得しています… ${new URL(url).host}`);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'minato-flood-nav/0.2', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = JSON.parse(await res.text());
      if (json.remark) throw new Error(json.remark);
      const roads = compactRoads(json);
      if (roads.ways.length < Number(process.env.MIN_WAYS ?? 2000)) throw new Error('道路の数が少なすぎます');
      await mkdir(new URL('.', out), { recursive: true });
      const tmp = new URL('roads.json.tmp', out);
      await writeFile(tmp, JSON.stringify(roads));
      await rename(tmp, out); // 途中で止まっても壊れたファイルを残さない
      console.log(`保存しました（道路 ${roads.ways.length}本）`);
      saved = true;
      break;
    } catch (e) {
      console.log(`  取得できませんでした: ${e.message}`);
    }
  }
  if (!saved && round < 2) {
    console.log('15秒待ってやり直します…');
    await new Promise((r) => setTimeout(r, 15000));
  }
}
if (!saved) {
  console.log('道路データなしで起動します。次回の起動時にもう一度取得します。');
  process.exitCode = 1;
}
