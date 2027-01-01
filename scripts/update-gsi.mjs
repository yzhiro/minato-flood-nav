// 国土地理院の指定緊急避難場所（洪水用・高潮用）を取得し、data/gsi-shelters.json に保存する。
// 利用上の注意への同意が必要なため、人がPCで実行し、同意したときだけ取得する
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { GSI_LAYERS, GSI_ZOOM, mergeKinds, toGsiShelters } from '../src/gsi-shelters.js';
import { AREA, WARDS } from '../src/wards.js';
import { toTilePixel } from '../src/geo.js';

const BASE = process.env.GSI_BASE ?? 'https://cyberjapandata.gsi.go.jp/xyz';
const out = new URL('../data/gsi-shelters.json', import.meta.url);

console.log(`
国土地理院「指定緊急避難場所」データを取得します（洪水用・高潮用、各区が登録したもの）。
取得するには、次のページの「ご利用上の注意」と利用規約への同意が必要です。
  https://www.gsi.go.jp/bousaichiri/hinanbasho-menseki.html
  https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html

注意の要点（正確な内容は上のページで確かめてください）
  1. 最新でない場合や、載っていない場合がある。最新の状況は各区に確かめること
  2. 「指定緊急避難場所」と「指定避難所」の違いと、災害の種類ごとの指定であることを理解して使うこと
  3. 随時更新されること
  4. 第三者に提供するときは、1〜3を正確に伝えること（このアプリでは画面の下に表示します）
`);
const rl = createInterface({ input: process.stdin, output: process.stdout });
// 入力がないまま閉じられたときは、同意していないものとして扱う
const answer = await Promise.race([
  rl.question('内容を確かめ、同意して取得しますか？ 同意する場合は y を入力: '),
  new Promise((r) => rl.once('close', () => r(''))),
]);
rl.close();
if (answer.trim().normalize('NFKC').toLowerCase() !== 'y') {
  console.log('取得しませんでした。前回のデータはそのままです。');
  process.exit(0);
}

const { areas } = JSON.parse(await readFile(new URL('../data/wards.json', import.meta.url), 'utf8'));
const a = toTilePixel(AREA.west, AREA.north, GSI_ZOOM);
const b = toTilePixel(AREA.east, AREA.south, GSI_ZOOM);
try {
  const byKind = {};
  for (const [kind, { id }] of Object.entries(GSI_LAYERS)) {
    byKind[kind] = [];
    for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) {
      const res = await fetch(`${BASE}/${id}/${GSI_ZOOM}/${x}/${y}.geojson`, { signal: AbortSignal.timeout(60000) });
      if (res.status === 404) continue; // その範囲に登録がない
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      byKind[kind].push(...toGsiShelters(await res.json(), kind, areas));
    }
  }
  const list = mergeKinds(byKind);
  const before = existsSync(out) ? JSON.parse(await readFile(out, 'utf8')).list.length : 0;
  if (!list.length || list.length < before / 2) throw new Error(`件数が少なすぎます（前回${before}件、今回${list.length}件）`);
  const date = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  await writeFile(out, `${JSON.stringify({ date, list }, null, 1)}\n`);
  console.log('\n保存しました。');
  for (const w of WARDS) {
    const c = (k) => list.filter((s) => s.ward === w.name && s.kinds.includes(k)).length;
    console.log(`  ${w.name}: 洪水用 ${c('flood')}件、高潮用 ${c('hightide')}件${c('flood') + c('hightide') ? '' : '（登録が見つかりません）'}`);
  }
} catch (e) {
  console.log(`取得できませんでした: ${e.message}\n前回のデータはそのままです。`);
  process.exitCode = 1;
}
