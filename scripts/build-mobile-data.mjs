// スマホ版が読む静的データ（避難所と、区画に分けた道路）を mobile/public/data に作る
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decode, toShelters } from '../src/shelters.js';
import { splitRoads } from '../src/tiles.js';

const at = (p) => new URL(`../${p}`, import.meta.url);
const CSV = process.env.SHELTER_URL ?? 'https://opendata.city.minato.tokyo.jp/dataset/5ead16f9-7a78-4f9a-a08c-afb66ad06b07/resource/46bd922e-ae9c-49b9-991a-609df5cc726b/download/minatokushisetsujoho_hinanjyo.csv';
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // 日本時間
await mkdir(at('mobile/public/data/'), { recursive: true });

// 避難所。取得できないときは前回のデータ（取得日つき）を残す
const sFile = at('mobile/public/data/shelters.json');
try {
  const res = await fetch(CSV, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = toShelters(decode(await res.arrayBuffer()));
  if (list.length < Number(process.env.MIN_SHELTERS ?? 30)) throw new Error(`件数が少なすぎます（${list.length}件）`);
  await writeFile(sFile, JSON.stringify({ date: today, list }));
  console.log(`避難所 ${list.length}件を保存しました`);
} catch (e) {
  console.log(`避難所データを取得できませんでした: ${e.message}`);
  if (!existsSync(sFile)) { console.log('避難所データがないため中止します。時間をおいてやり直してください。'); process.exit(1); }
  console.log('前回取得したデータを使います。');
}

// 道路
const rFile = at('public/data/roads.json');
if (!existsSync(rFile)) spawnSync(process.execPath, [fileURLToPath(at('scripts/fetch-roads.mjs'))], { stdio: 'inherit' });
if (!existsSync(rFile)) { console.log('道路データがないため中止します。時間をおいてやり直してください。'); process.exit(1); }
const roads = JSON.parse(await readFile(rFile, 'utf8'));
const cells = splitRoads(roads);
await rm(at('mobile/public/data/roads/'), { recursive: true, force: true });
await mkdir(at('mobile/public/data/roads/'), { recursive: true });
let max = 0;
for (const [k, c] of Object.entries(cells)) {
  const text = JSON.stringify(c);
  max = Math.max(max, text.length);
  await writeFile(at(`mobile/public/data/roads/${k}.json`), text);
}
await writeFile(at('mobile/public/data/roads/index.json'), JSON.stringify({ date: roads.created, cells: Object.keys(cells) }));
console.log(`道路を${Object.keys(cells).length}区画に分けました（最大 ${Math.round(max / 1024)}KB、圧縮前）`);
