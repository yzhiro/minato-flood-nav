import './style.css';
import { createMap } from './map.js';
import { HAZARDS, DEPTHS, depthAt, depthAround } from './hazard.js';
import { loadShelters } from './shelters.js';
import { hasRouting, getRoute } from './routing.js';
import { chooseShelters, floodedLength } from './plan.js';
import { loadGraph, planRoutes } from './roads.js';
import { inMinatoArea } from './geo.js';
import { meters, walkText, floodText, avoidLabel, noAvoidText, routeNotes } from './text.js';

const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k != null));
  return e;
};
const notice = (msg) => $('notices').append(h('p', { textContent: msg }));

let kind = 'flood';
let base = []; // 避難所（浸水深なし）
let shelters = []; // 避難所（今の災害種別の浸水深つき）
let slow = false; // ゆっくり歩く人（高齢者・子ども連れなど）
let origin = null;
let job = 0; // 古い検索結果が後から上書きするのを防ぐ番号

$('legend').append(
  ...DEPTHS.filter((d) => d.label !== '0.3m未満').map((d) =>
    h('li', {}, h('i', { style: `background:rgb(${d.rgb})` }), d.label)
  )
);

const map = await createMap($('map'), { onPick, onError: notice });
if (!map.hasTerrain && !import.meta.env.VITE_CESIUM_TOKEN) notice('Cesiumのトークンが未設定のため、地形は平らに表示しています。');
const roads = loadGraph()
  .catch((e) => { console.error(e); return null; })
  .then((g) => {
    if (!g) notice(`道路データがないため、浸水を避けるルートは使えません。${hasRouting ? '最短ルートだけ' : '直線だけ'}を表示します。アプリを起動し直すと、もう一度取得します。`);
    return g;
  });

function onPick({ shelter, point, buildingHeight }) {
  if (shelter) return showShelter(shelter);
  search({ ...point, buildingHeight, label: '選んだ地点' });
}

function showShelter(s) {
  job++;
  map.setRoute(null);
  $('result').replaceChildren(
    h('h2', { textContent: s.name }),
    h('p', { className: 'sub', textContent: s.address }),
    h('p', { textContent: `${HAZARDS[kind].label}の想定浸水深：${s.depth ? s.depth.label : '確認できません'}` }),
    s.closed ? h('p', { className: 'warn', textContent: '港区のデータで、工事などのため全部または一部が使用不可とされています。' }) : ''
  );
}

async function rateShelters() {
  const k = kind;
  const rated = await Promise.all(base.map(async (s) => ({ ...s, depth: await depthAround(k, s) })));
  if (k !== kind) return;
  shelters = rated;
  map.setShelters(rated);
}

/** 道路データがあれば2通り、なければMapboxの最短だけを返す */
async function findRoutes(p, targets, k, depthFn) {
  const g = await roads;
  let plans = targets.map(() => null);
  if (g) {
    try {
      plans = await planRoutes(g, p, targets, k, depthFn, { slow });
    } catch (e) {
      console.error(e);
    }
  }
  return Promise.all(
    targets.map(async (s, i) => {
      if (plans[i]) return { ...s, ...plans[i], compared: true };
      try {
        const r = hasRouting ? await getRoute(p, s) : null;
        if (r) return { ...s, shortest: { ...r, flood: await floodedLength(r.coords, depthFn) } };
      } catch (e) {
        console.error(e);
      }
      return s;
    })
  );
}

function routeText(r) {
  const { text, warn } = floodText(r.flood, slow);
  return [h('span', { textContent: walkText(r) }), h('span', { className: warn ? 'warn' : '', textContent: text })];
}

async function search(p) {
  const id = ++job;
  const k = kind;
  origin = p;
  const out = $('result');
  map.setRoute(null);
  if (!inMinatoArea(p)) {
    map.setOrigin(p, null);
    out.replaceChildren(h('p', { className: 'warn', textContent: 'この試作は港区だけに対応しています。港区内の地点を選んでください。' }));
    return;
  }
  out.replaceChildren(h('p', { className: 'sub', textContent: '浸水想定と避難所を調べています…' }));
  await ready;
  const [depth, around] = await Promise.all([depthAt(k, p), depthAround(k, p, 30)]);
  if (id !== job) return;
  map.setOrigin(p, depth);

  const head = [h('p', { className: 'sub', textContent: `${p.label}・${HAZARDS[k].label}` })];
  if (!depth) {
    head.push(h('h2', { textContent: '浸水深を確認できません' }), h('p', { textContent: 'データを取得できませんでした。公式のハザードマップで確認してください。' }));
  } else if (depth.rank === 0) {
    head.push(h('h2', { textContent: '浸水想定の着色なし' }), h('p', { textContent: '想定図で色が付いていない地点です。浸水しないという意味ではありません。' }));
  } else {
    head.push(h('h2', { className: `r${Math.min(depth.rank, 4)}`, textContent: `想定浸水深 ${depth.label}` }));
  }
  // 色の境目では1点だけの判定が誤解を招くため、周囲も知らせる
  if (depth && around && around.max > depth.max) {
    head.push(h('p', { className: 'warn', textContent: `周囲約30mに${around.label}の想定があります。` }));
  } else if (depth && !around) {
    head.push(h('p', { className: 'warn', textContent: '周囲の浸水想定は確認できません。' }));
  }
  if (p.address) head.push(h('p', { className: 'sub', textContent: '住所の代表地点1か所の結果です。町全体の結果ではないので、地図で目的の建物をクリックして確かめてください。' }));
  if (p.buildingHeight) head.push(h('p', { textContent: `この建物の高さ：${p.buildingHeight.toFixed(1)}m` }));

  if (!shelters.length) {
    out.replaceChildren(...head, h('p', { className: 'warn', textContent: '避難所データを取得できないため、避難先は表示できません。' }));
    return;
  }
  const { candidates, skipped } = chooseShelters(p, shelters);
  if (!candidates.length) {
    out.replaceChildren(...head, h('p', { className: 'warn', textContent: '浸水想定の外にある避難所を確認できませんでした。' }));
    return;
  }

  const depthFn = (q) => depthAt(k, q);
  const busy = h('p', { className: 'sub', textContent: '浸水を避ける道を調べています…' });
  out.replaceChildren(...head, busy);
  let list = await findRoutes(p, candidates, k, depthFn);
  if (id !== job) return;
  // 全候補の経路が取れたときだけ並べ替える（直線距離と混ぜない）
  if (list.every((s) => s.burden != null)) list.sort((a, b) => a.burden - b.burden);

  const ul = h('ul', { className: 'places' });
  const select = (s, li) => {
    ul.querySelectorAll('li.place').forEach((x) => {
      x.querySelector('button').setAttribute('aria-pressed', String(x === li));
      x.querySelectorAll('.routes, .note').forEach((e) => e.remove());
    });
    const note = (r, other) => {
      li.querySelectorAll('.note').forEach((e) => e.remove());
      li.append(...routeNotes(r, other, slow).map((t) => h('p', { className: 'note warn', textContent: t })));
    };
    if (!s.shortest) return map.setRoute({ coords: [[p.lon, p.lat], [s.lon, s.lat]] }, { straight: true });
    if (!s.avoid) {
      map.setRoute(s.shortest);
      if (s.compared) li.append(h('p', { className: 'routes sub', textContent: noAvoidText(s.shortest.flood) }));
      note(s.shortest);
      return;
    }
    const box = h('div', { className: 'routes', role: 'group', ariaLabel: 'ルートの選択' });
    const options = [[avoidLabel(s.avoid), s.avoid, s.shortest], ['最短', s.shortest, s.avoid]].map(([label, r, other]) => {
      const b = h('button', { type: 'button' }, h('strong', { textContent: label }), ...routeText(r));
      b.onclick = () => show(b, r, other, true);
      return [b, r, other];
    });
    const show = (b, r, other, keepView) => {
      options.forEach(([x]) => x.setAttribute('aria-pressed', String(x === b)));
      map.setRoute(r, { other, keepView });
      note(r, other);
    };
    box.append(...options.map(([b]) => b));
    li.append(box);
    show(...options[0], false);
  };
  for (const s of list) {
    const r = s.avoid ?? s.shortest;
    const btn = h('button', { type: 'button' }, h('strong', { textContent: s.name }),
      ...(r ? routeText(r) : [h('span', { textContent: `直線 ${meters(s.direct)}（経路を取得できませんでした）` })]));
    const li = h('li', { className: 'place' }, btn);
    btn.onclick = () => select(s, li);
    ul.append(li);
  }
  out.replaceChildren(
    ...head,
    h('h3', { textContent: '浸水想定の外にある避難所' }),
    ul,
    skipped.length
      ? h('p', { className: 'sub', textContent: `より近くても候補から外した避難所：${skipped.map((s) => `${s.name}（${s.depth ? s.depth.label : '浸水深不明'}）`).join('、')}` })
      : ''
  );
  select(list[0], ul.querySelector('li'));
}

document.querySelectorAll('input[name=kind]').forEach((r) =>
  r.addEventListener('change', async () => {
    kind = r.value;
    map.setHazard(kind);
    ready = rateShelters();
    if (origin) search(origin);
    else { await ready; $('result').replaceChildren(intro()); }
  })
);
$('slow').addEventListener('change', (e) => {
  slow = e.target.checked;
  if (origin) search(origin);
});
$('light').addEventListener('change', (e) => map.setLight(e.target.checked));
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('address').value.trim();
  if (!q) return;
  const id = ++job;
  const out = $('result');
  out.replaceChildren(h('p', { className: 'sub', textContent: '住所を探しています…' }));
  try {
    const word = q.includes('港区') ? q : `東京都港区${q}`;
    const res = await fetch(`/api/address?q=${encodeURIComponent(word)}`);
    if (!res.ok) throw new Error(res.status);
    const found = (await res.json()).find((f) => /港区/.test(f.properties.title) && inMinatoArea({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
    if (id !== job) return;
    if (!found) return out.replaceChildren(h('p', { className: 'warn', textContent: '港区内の住所が見つかりません。「芝浦1丁目」のように入力してください。' }));
    const [lon, lat] = found.geometry.coordinates;
    search({ lon, lat, label: found.properties.title, address: true });
  } catch (err) {
    console.error(err);
    if (id === job) out.replaceChildren(h('p', { className: 'warn', textContent: '住所検索に接続できません。地図をクリックして地点を選んでください。' }));
  }
});

const intro = () => h('p', { className: 'sub', textContent: '地図をクリックするか、住所を入力すると、想定浸水深と避難所までの道のりを表示します。' });
$('result').replaceChildren(intro());
map.setHazard(kind);
let ready = (async () => {
  try {
    base = await loadShelters();
    await rateShelters();
  } catch (e) {
    console.error(e);
    notice('港区の避難所データを取得できませんでした。');
  }
})();
