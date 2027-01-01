// スマホ版が読む静的データ（避難所と、区画に分けた道路）を mobile/public/data に作る
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decode, toShelters } from '../src/shelters.js';
import { splitRoads } from '../src/tiles.js';
import { combine } from '../src/gsi-shelters.js';

const at = (p) => new URL(`../${p}`, import.meta.url);
const CSV = process.env.SHELTER_URL ?? 'https://opendata.city.minato.tokyo.jp/dataset/5ead16f9-7a78-4f9a-a08c-afb66ad06b07/resource/46bd922e-ae9c-49b9-991a-609df5cc726b/download/minatokushisetsujoho_hinanjyo.csv';
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // 日本時間
await mkdir(at('mobile/public/data/'), { recursive: true });
const rFile = at('public/data/roads-wards.json');

if (!process.argv.includes('--shelters')) {
  // 道路
  if (!existsSync(rFile)) spawnSync(process.execPath, [fileURLToPath(at('scripts/fetch-wards-roads.mjs'))], { stdio: 'inherit' });
  if (!existsSync(rFile)) { console.log('道路データがないため中止します。時間をおいてやり直してください。'); process.exit(1); }
}

// 港区の避難所。港区のサイトはGitHubの自動処理からのアクセスを受け付けないため、
// 手元のPCで取得して data/shelters.json に置き（Gitで管理）、公開時はそれを使う
const sFile = at('data/shelters.json');
if (!process.env.CI) {
  try {
    const res = await fetch(CSV, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = toShelters(decode(await res.arrayBuffer()));
    if (list.length < Number(process.env.MIN_SHELTERS ?? 30)) throw new Error(`件数が少なすぎます（${list.length}件）`);
    await mkdir(at('data/'), { recursive: true });
    await writeFile(sFile, `${JSON.stringify({ date: today, list }, null, 1)}\n`);
    console.log(`避難所 ${list.length}件を保存しました`);
  } catch (e) {
    console.log(`避難所データを取得できませんでした: ${e.message}`);
  }
}
if (!existsSync(sFile)) { console.log('data/shelters.json がありません。PCで update-shelters.bat を実行してください。'); process.exit(1); }
// ほかの区は、利用上の注意に同意してPCで取得したもの（scripts/update-gsi.mjs）。なければ「未収録」と表示する
const gFile = at('data/gsi-shelters.json');
const read = async (f) => JSON.parse(await readFile(f, 'utf8'));
await writeFile(at('mobile/public/data/shelters.json'), JSON.stringify(combine(await read(sFile), existsSync(gFile) ? await read(gFile) : null, await read(at('data/ward-shelters.json')))));
if (!existsSync(gFile)) console.log('国土地理院の避難場所データがまだありません。PCで update-shelters.bat を実行すると取得できます。');
if (process.argv.includes('--shelters')) process.exit(0);

const roads = await read(rFile);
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
