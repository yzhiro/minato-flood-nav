import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';
import { HAZARDS, DEPTHS, DIRECT, MAX_ZOOM, source, tileUrl, depthAt, depthAround } from '../../src/hazard.js';
import { distance } from '../../src/geo.js';
import { AREA, WARDS, wardAt, wardInfo, pickAddresses } from '../../src/wards.js';
import { fits } from '../../src/gsi-shelters.js';
import { areas } from '../../data/wards.json';
import { chooseShelters, floodedLength } from '../../src/plan.js';
import { buildGraph, planRoutes, routeBox } from '../../src/roads.js';
import { cellsInBox, mergeCells } from '../../src/tiles.js';
import { meters, walkText, floodText, avoidLabel, noAvoidText, routeNotes, isRisky } from '../../src/text.js';

source.bases = import.meta.env.DEV ? [DIRECT, '/api/hazard'] : [DIRECT];
source.zoom = 16;

const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
};
// 結果欄を差し替える。条件に合わず空になった項目（false・0など）は表示しない
const fill = (...kids) => $('result').replaceChildren(...kids.filter(Boolean));
const p = (textContent, className = '') => h('p', { textContent, className });
const getJson = async (url, options) => {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
};

/* ---------- 結果パネル（下から引き出す） ---------- */
const sheet = $('sheet');
const grip = $('grip');
const wide = matchMedia('(min-width: 700px)');
const peek = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--peek'));
function openSheet(open) {
  sheet.classList.toggle('open', open);
  sheet.style.setProperty('--h', open ? '72dvh' : 'var(--peek)');
  grip.setAttribute('aria-expanded', String(open));
  grip.lastChild.textContent = open ? '地図を見る' : '結果を広げる';
  if (!open) $('body').scrollTop = 0;
}
let drag = null;
let dragEnd = -1000;
grip.addEventListener('pointerdown', (e) => {
  drag = { y: e.clientY, h: sheet.offsetHeight, moved: false };
  grip.setPointerCapture(e.pointerId);
});
grip.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dy = drag.y - e.clientY;
  if (!drag.moved && Math.abs(dy) < 6) return;
  drag.moved = true;
  sheet.classList.add('drag');
  sheet.style.setProperty('--h', `${Math.max(peek(), drag.h + dy)}px`);
});
const drop = (e) => {
  if (!drag) return;
  const { moved, y } = drag;
  drag = null;
  sheet.classList.remove('drag');
  if (!moved) return;
  dragEnd = performance.now(); // 引き終わりのclickで開閉が逆戻りするのを防ぐ
  openSheet(y - e.clientY > 0);
};
grip.addEventListener('pointerup', drop);
grip.addEventListener('pointercancel', drop);
grip.addEventListener('click', () => {
  if (performance.now() - dragEnd > 350) openSheet(!sheet.classList.contains('open'));
});

/* ---------- 地図 ---------- */
const bounds = L.latLngBounds([AREA.south, AREA.west], [AREA.north, AREA.east]);
const map = L.map('map', { zoomControl: false, preferCanvas: true, minZoom: 11, maxBounds: bounds.pad(0.3), attributionControl: false });
L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);
if (matchMedia('(pointer: fine)').matches) L.control.zoom({ position: 'topright' }).addTo(map);
map.fitBounds([[35.632, 139.728], [35.668, 139.762]]);
L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
  maxZoom: 18, opacity: 0.7, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>',
}).addTo(map);
const hazardLayer = L.tileLayer(tileUrl('flood', DIRECT), {
  opacity: 0.65, maxZoom: 18, maxNativeZoom: MAX_ZOOM, bounds,
  attribution: '<a href="https://disaportal.gsi.go.jp/">ハザードマップポータルサイト</a>・<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>',
}).addTo(map);
// 対象の区の境界線
map.createPane('wards').style.zIndex = 405;
for (const a of areas) {
  if (wardInfo(a.name)) L.polygon(a.rings.map((ring) => ring.map(([lon, lat]) => [lat, lon])), { pane: 'wards', color: '#3f4f58', weight: 1.5, opacity: 0.55, fill: false, interactive: false }).addTo(map);
}
// ルートの上に避難所と現在地の丸を重ねる
map.createPane('lines').style.zIndex = 410;
map.createPane('marks').style.zIndex = 420;
const dots = L.layerGroup().addTo(map);
const lines = L.layerGroup().addTo(map);
const here = L.layerGroup().addTo(map);

/* ---------- 状態 ---------- */
let kind = 'flood';
let slow = false; // ゆっくり歩く人（高齢者・子ども連れなど）
let origin = null;
let job = 0; // 古い検索結果が後から上書きするのを防ぐ番号
let shelters = []; // 避難先。kindsがあるものは、その災害のときだけ使う
let sources = [];
const FAR = 3000; // 直線でこれより遠い避難先は案内しない（m）
const rated = { flood: new Map(), hightide: new Map() }; // 避難所番号 → 浸水深

function drawShelters() {
  dots.clearLayers();
  const far = map.getZoom() < 14; // 引いた地図では点を小さくして重なりを減らす
  shelters.forEach((s, i) => {
    if (!fits(s, kind)) return;
    const known = rated[kind].has(i);
    const d = rated[kind].get(i);
    const color = s.closed || (known && !d) ? '#66737b' : !known ? '#66737b' : d.rank ? '#c2410c' : '#0b6e4f';
    const hollow = !known && !s.closed;
    L.circleMarker([s.lat, s.lon], { pane: 'marks', radius: far ? 4 : 8, color: hollow ? color : '#fff', weight: far ? 1.5 : hollow ? 3 : 2, fillColor: hollow ? '#fff' : color, fillOpacity: 1, bubblingMouseEvents: false })
      .on('click', () => showShelter(i))
      .addTo(dots);
  });
}

let wasFar = null;
map.on('zoomend', () => {
  const far = map.getZoom() < 14;
  if (far !== wasFar) drawShelters();
  wasFar = far;
});

// 何のデータによる避難先か。港区は区民避難所、ほかの区は災害の種類ごとの指定緊急避難場所
const typeText = (s, k) => `${s.ward}・${sources[s.type]?.type ?? '避難先'}${s.kinds && !sources[s.type]?.own ? `（${HAZARDS[k].label}用）` : ''}`;

async function showShelter(i) {
  const s = shelters[i];
  const k = kind;
  const id = ++job;
  lines.clearLayers();
  const head = [h('h1', { textContent: s.name }), p(typeText(s, k), 'sub'), p(s.address, 'sub')];
  fill(...head, p('浸水想定を調べています…', 'sub'));
  const d = await rate(i, k);
  if (id !== job) return;
  drawShelters();
  fill(...head,
    p(`${HAZARDS[k].label}の想定浸水深：${d ? d.label : '確認できません'}`, d && !d.rank ? '' : 'warn'),
    s.closed && p('区のデータで、工事などのため全部または一部が使用不可とされています。', 'warn'),
    d?.rank > 0 && p('敷地が浸水想定の中にあります。何階が使えるかを区に確かめてください。', 'sub'));
}

async function rate(i, k) {
  if (rated[k].has(i) && rated[k].get(i)) return rated[k].get(i); // 不明だったものは調べ直す
  const d = await depthAround(k, shelters[i]);
  rated[k].set(i, d);
  return d;
}

/** 近い順に調べ、浸水想定の外の避難所が3か所見つかったら止める（通信を減らすため） */
async function findShelters(o, k) {
  const order = shelters.map((s, i) => [distance(o, s), i])
    .filter(([d, i]) => d <= FAR && !shelters[i].closed && fits(shelters[i], k)).sort((a, b) => a[0] - b[0]);
  const seen = [];
  for (let at = 0; at < order.length; at += 4) {
    const part = await Promise.all(order.slice(at, at + 4).map(async ([, i]) => ({ ...shelters[i], depth: await rate(i, k) })));
    seen.push(...part);
    if (seen.filter((s) => s.depth?.rank === 0).length >= 3) break;
    if (at >= 8 && seen.every((s) => !s.depth)) break; // 通信できないときに全件を試さない
  }
  const chosen = chooseShelters(o, seen);
  // いちばん近い候補よりずっと遠いものは外す（長い道を勧めず、通信も減らす）
  const limit = (chosen.candidates[0]?.direct ?? 0) * 2 + 500;
  chosen.candidates = chosen.candidates.filter((s) => s.direct <= limit);
  const nearest = chosen.candidates[0]?.direct ?? FAR;
  const unregistered = shelters.filter((s) => !s.closed && !fits(s, k) && distance(o, s) < nearest).sort((a, b) => distance(o, a) - distance(o, b)).slice(0, 3);
  return { ...chosen, unregistered, near: seen.slice(0, 3).map((s) => ({ ...s, direct: distance(o, s) })) };
}

/* ---------- 道路（必要な区画だけ） ---------- */
const roadIndex = getJson('./data/roads/index.json', { cache: 'no-cache' }).catch((e) => { console.error(e); return null; });
const cells = new Map();
let graph = null;
async function loadRoads(box) {
  const index = await roadIndex;
  if (!index) return null;
  const all = cellsInBox(box).filter((k) => index.cells.includes(k));
  const need = all.filter((k) => !cells.has(k));
  const got = await Promise.all(need.map(async (k) => [k, await getJson(`./data/roads/${k}.json`)]));
  for (const [k, c] of got) cells.set(k, c);
  // 今回の範囲だけで組み立てる。前に調べた離れた地域を混ぜると、
  // そちらが道路網の本体とみなされ、今いる場所の道が使われなくなる
  const id = all.join();
  if (graph?.id !== id) graph = { id, g: buildGraph(mergeCells(all.map((k) => cells.get(k)))) };
  return graph.g;
}

/* ---------- 経路の表示 ---------- */
const latlngs = (coords) => coords.map(([lon, lat]) => [lat, lon]);
function drawRoute(main, other, { straight = false, fit = true } = {}) {
  lines.clearLayers();
  const line = (coords, color, weight, extra = {}) => L.polyline(latlngs(coords), { color, weight, interactive: false, pane: 'lines', ...extra }).addTo(lines);
  if (other) { line(other.coords, '#fff', 6); line(other.coords, '#5d6b75', 3, { dashArray: '2 6' }); }
  if (straight) line(main.coords, '#0b4f8a', 3, { dashArray: '6 8' });
  else {
    line(main.coords, '#fff', 9);
    for (const q of main.flood.parts) line(q.coords, q.wet ? '#e36209' : '#0b4f8a', 6);
  }
  if (!fit) return;
  const b = L.latLngBounds(latlngs([...main.coords, ...(other?.coords ?? [])]));
  map.fitBounds(b, { paddingTopLeft: [30, 125], paddingBottomRight: [30, 45], maxZoom: 17, animate: false });
}

const spans = (r) => {
  const f = floodText(r.flood, slow);
  return [h('span', { textContent: walkText(r) }), h('span', { textContent: f.text, className: f.warn ? 'warn' : '' })];
};

/* ---------- 調べる ---------- */
const WARD_NAMES = WARDS.map((w) => w.name).join('・');
const link = (w, text) => h('a', { href: w.url, target: '_blank', rel: 'noopener', textContent: text });
async function search(o, { zoom = true } = {}) {
  const id = ++job;
  const k = kind;
  origin = o;
  lines.clearLayers();
  here.clearLayers();
  L.circleMarker([o.lat, o.lon], { pane: 'marks', radius: 10, color: '#fff', weight: 3, fillColor: '#0b4f8a', fillOpacity: 1, interactive: false }).addTo(here);
  if (o.accuracy > 30) L.circle([o.lat, o.lon], { radius: o.accuracy, color: '#0b4f8a', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(here);
  const place = wardAt(o, areas);
  const ward = wardInfo(place);
  if (!ward) {
    fill(h('h1', { textContent: place ? `${place}は対象外です` : '対象の区の外です' }), p(`対応しているのは${WARD_NAMES}です。`));
    return;
  }
  if (zoom) map.setView([o.lat, o.lon], 16, { animate: false }); // 動きの途中だと、次のfitBoundsが効かない
  fill(p(`${o.label}・${HAZARDS[k].label}`, 'sub'), p('浸水想定を調べています…'));

  const [depth, around] = await Promise.all([depthAt(k, o), depthAround(k, o, 30)]);
  if (id !== job) return;
  const head = [p(`${o.label}・${HAZARDS[k].label}`, 'sub')];
  const pick = p('', 'pick'); // 広げなくても、選んだ避難所と徒歩時間が見えるようにする
  const caution = [];
  const notes = [];
  if (!depth) {
    head.push(h('h1', { textContent: '浸水深を確認できません', className: 'warn' }));
    notes.push(p('データを取得できませんでした。通信状態を確かめるか、公式のハザードマップをご覧ください。'));
  } else if (!depth.rank && around?.rank) {
    // 1点だけの「着色なし」で安心させないよう、近くの想定を見出しにする
    head.push(h('h1', { textContent: `すぐ近くに${around.label}の浸水想定`, className: 'warn' }));
    caution.push(p('選んだ地点は着色なしですが、周囲約30mに想定があります。', 'sub'));
  } else if (!depth.rank) {
    head.push(h('h1', { textContent: '浸水想定の着色なし' }));
    caution.push(p('浸水しないという意味ではありません。', 'sub'));
  } else head.push(h('h1', { textContent: `想定浸水深 ${depth.label}`, className: depth.rank >= 2 ? 'warn' : '' }));
  head.push(pick);
  if (depth?.rank && around?.max > depth.max) head.push(p(`周囲約30mに${around.label}の想定があります。`, 'warn'));
  else if (depth && !around) head.push(p('周囲の浸水想定は確認できません。', 'warn'));
  if (o.address) notes.push(p('住所の代表地点1か所の結果です。地図で目的の建物をタップして確かめてください。', 'sub'));
  if (o.accuracy > 30) notes.push(p(`現在地には約${Math.round(o.accuracy)}mの誤差があります。ずれているときは地図をタップしてください。`, 'sub'));

  head.push(...caution);

  if (ward.guide) {
    const dry = depth?.rank === 0 && around?.rank === 0; // ここ自体が浸水想定の外
    pick.textContent = dry ? '動く前に、区のマップで確かめてください' : '早めに、浸水しない地域へ';
    return fill(...head,
      h('h2', { textContent: `${ward.name}では、施設へのルートを案内していません` }),
      p('浸水が長く続く想定の地域が広く、洪水では2週間以上の所もあります。近くの施設へ避難すると、孤立するおそれがあります。'),
      h('ul', { className: 'plain' },
        h('li', { textContent: dry ? 'この地点は着色がないため、建物の中にとどまるほうが安全な場合があります。区のマップと避難情報で確かめてください。' : '区が避難を呼びかけたら、浸水する前に移動してください。' }),
        !dry && h('li', { textContent: '行き先は、区の外の親戚・知人宅や宿泊先か、区のマップで緑の線に囲まれた「浸水しない区域」を考えてください。' }),
        h('li', { textContent: '逃げ遅れたときは、自宅や近くの公共施設の、想定される深さより高い階へ移ってください。' })),
      h('p', {}, h('a', { href: ward.guide, target: '_blank', rel: 'noopener', textContent: `${ward.name}の水害ハザードマップを見る` })),
      ...notes);
  }

  const busy = p('避難先までの道を調べています…', 'sub');
  fill(...head, busy, ...notes);
  await ready;
  if (!shelters.length) return id === job && fill(...head, p('避難先データを読み込めませんでした。通信状態を確かめて、開き直してください。', 'warn'), ...notes);

  // 出発地の区のデータがないときは、遠い他区の避難先を勧めず、区の案内だけを示す
  if (!shelters.some((s) => s.ward === ward.name && fits(s, k))) {
    pick.textContent = `${ward.name}の案内を確かめてください`;
    return fill(...head,
      h('h2', { textContent: `${ward.name}の${HAZARDS[k].label}用の避難先は未収録です` }),
      p('ほかの区の避難先は遠いことがあるため、表示していません。'),
      h('p', {}, h('a', { href: ward.url, target: '_blank', rel: 'noopener', textContent: `${ward.name}の案内を見る` })),
      ...notes);
  }

  const { candidates, skipped, near, unregistered } = await findShelters(o, k);
  const others = unregistered.length > 0 && p(`近くにありますが、${HAZARDS[k].label}用と確認できない施設：${unregistered.map((s) => s.name).join('、')}`, 'sub');
  if (id !== job) return;
  drawShelters();
  if (!candidates.length) {
    return fill(...head,
      p(near.length && near.every((s) => !s.depth) ? '避難先の浸水想定を確認できませんでした。通信状態を確かめてください。' : `直線${FAR / 1000}km以内に、浸水想定の外にある避難先が見つかりません。`, 'warn'),
      h('p', {}, '建物の上の階への避難や、早めに区の外へ移る方法も含めて、', link(ward, `${ward.name}の案内`), 'を確かめてください。'),
      near.length > 0 && h('h2', { textContent: '近くの避難先（浸水想定の中・不明）' }),
      near.length > 0 && p('敷地は浸水想定の中か、確認できません。何階が使えるかと開設状況を、区に確かめてください。', 'sub'),
      near.length > 0 && h('ul', { className: 'plain' }, ...near.map((s) => h('li', { textContent: `${s.name}（${s.ward}・直線で${meters(s.direct)}・${s.depth ? `想定${s.depth.label}` : '浸水深不明'}）` }))),
      others,
      ...notes);
  }

  const depthFn = (q) => depthAt(k, q);
  let plans = candidates.map(() => null);
  try {
    const g = await loadRoads(routeBox([o, ...candidates]));
    if (g) plans = await planRoutes(g, o, candidates, k, depthFn, { slow });
  } catch (e) {
    console.error(e);
  }
  if (id !== job) return;
  const list = candidates.map((s, i) => ({ ...s, ...plans[i] }));
  if (list.every((s) => s.shortest)) list.sort((a, b) => a.burden - b.burden);

  const ul = h('ul', { className: 'places' });
  const select = (s, li, fit = true) => {
    ul.querySelectorAll('.place').forEach((x) => {
      x.firstChild.setAttribute('aria-pressed', String(x === li));
      x.querySelectorAll('.routes, .note').forEach((e) => e.remove());
    });
    const note = (r, other) => {
      li.querySelectorAll('.note').forEach((e) => e.remove());
      li.append(...routeNotes(r, other, slow).map((t) => p(t, 'note warn')));
    };
    const label = (r) => {
      const risky = r && isRisky(r.flood, slow);
      pick.classList.toggle('warn', Boolean(risky));
      pick.textContent = (risky ? '危険な区間あり・' : '') + `${r ? walkText(r) : `直線で${meters(s.direct)}`} → ${s.name}`;
    };
    label(s.avoid ?? s.shortest);
    if (!s.shortest) return drawRoute({ coords: [[o.lon, o.lat], [s.lon, s.lat]] }, null, { straight: true, fit });
    if (!s.avoid) {
      li.append(p(noAvoidText(s.shortest.flood), 'routes'));
      note(s.shortest);
      return drawRoute(s.shortest, null, { fit });
    }
    const opts = [[avoidLabel(s.avoid), s.avoid, s.shortest], ['最短', s.shortest, s.avoid]].map(([title, r, other]) => {
      const b = h('button', { type: 'button' }, h('strong', { textContent: title }), ...spans(r));
      b.onclick = () => { show(b, r, other, false); if (!wide.matches) openSheet(false); };
      return [b, r, other];
    });
    const show = (b, r, other, f) => {
      opts.forEach(([x]) => x.setAttribute('aria-pressed', String(x === b)));
      label(r);
      note(r, other);
      drawRoute(r, other, { fit: f });
    };
    li.append(h('div', { className: 'routes', role: 'group', ariaLabel: 'ルートの選択' }, ...opts.map(([b]) => b)));
    show(...opts[0], fit);
  };
  for (const s of list) {
    const r = s.avoid ?? s.shortest;
    const b = h('button', { type: 'button' }, h('strong', { textContent: s.name }), h('span', { textContent: typeText(s, k), className: 'sub' }),
      ...(r ? spans(r) : [h('span', { textContent: `直線で${meters(s.direct)}（道のりを調べられませんでした）` })]));
    const li = h('li', { className: 'place' }, b);
    b.onclick = () => select(s, li);
    ul.append(li);
  }
  fill(...head, h('h2', { textContent: '浸水想定の外にある避難先' }), ul,
    skipped.length > 0 && p(`より近くても候補から外した避難先：${skipped.map((s) => `${s.name}（${s.depth ? s.depth.label : '浸水深不明'}）`).join('、')}`, 'sub'),
    others,
    ...notes);
  select(list[0], ul.firstChild);
}

/* ---------- 操作 ---------- */
map.on('click', (e) => search({ lat: e.latlng.lat, lon: e.latlng.lng, label: '選んだ地点' }, { zoom: false }));

document.querySelectorAll('input[name=kind]').forEach((r) =>
  r.addEventListener('change', () => {
    kind = r.value;
    hazardLayer.setUrl(tileUrl(kind, DIRECT));
    drawShelters();
    if (origin) search(origin, { zoom: false });
  }));

$('slow').addEventListener('change', (e) => {
  slow = e.target.checked;
  if (origin) search(origin, { zoom: false });
});

$('locate').addEventListener('click', () => {
  if (!isSecureContext || !navigator.geolocation) {
    return fill(h('h1', { textContent: '現在地を使えません' }), p('この開き方では、ブラウザが現在地の利用を許可しません。住所を入力するか、地図をタップしてください。'));
  }
  const id = ++job;
  $('locate').disabled = true;
  fill(p('現在地を確かめています…'));
  navigator.geolocation.getCurrentPosition(
    ({ coords: c }) => {
      $('locate').disabled = false;
      if (id === job) search({ lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, label: '現在地' });
    },
    (e) => {
      $('locate').disabled = false;
      if (id !== job) return;
      fill(h('h1', { textContent: '現在地を取得できません' }),
        p(e.code === 1 ? '位置情報の利用が許可されていません。ブラウザの設定で許可するか、地図をタップしてください。' : '電波の良い場所でもう一度試すか、地図をタップしてください。'));
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
});

const ADDRESS = ['https://msearch.gsi.go.jp/address-search/AddressSearch', ...(import.meta.env.DEV ? ['/api/address'] : [])];
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('address').value.trim();
  if (!q) return $('address').focus();
  $('address').blur();
  const id = ++job;
  origin = null; // 前の地点の結果と地図の線を残さない
  lines.clearLayers();
  here.clearLayers();
  fill(p('住所を探しています…'));
  // 「港区」だけでは他県の同名の区も当たるため、区名で始まる入力には「東京都」を補う
  const word = encodeURIComponent(WARDS.some((w) => q.startsWith(w.name)) ? `東京都${q}` : q);
  let found = null;
  for (const url of ADDRESS) {
    try { found = await getJson(`${url}?q=${word}`); break; } catch (err) { console.error(err); }
  }
  if (id !== job) return;
  if (!Array.isArray(found)) return fill(h('h1', { textContent: '住所検索につながりません' }), p('地図をタップして地点を選んでください。'));
  const hits = pickAddresses(found, areas);
  if (!hits.length) return fill(h('h1', { textContent: '対象の区に住所が見つかりません' }), p('「芝浦3丁目」「銀座4丁目」のように、町名と丁目で入力してください。'), p(`対応しているのは${WARD_NAMES}です。`, 'sub'));
  const go = ({ lon, lat, title }) => search({ lon, lat, label: title, address: true });
  if (hits.length === 1) return go(hits[0]);
  // 同じ町名が複数の区にあるときは、勝手に決めずに選んでもらう
  fill(h('h1', { textContent: 'どちらの住所ですか？' }), h('ul', { className: 'places' }, ...hits.map((x) => h('li', {},
    h('button', { type: 'button', onclick: () => go(x) }, h('strong', { textContent: x.title }))))));
});

/* ---------- 起動 ---------- */
$('legend').append(...DEPTHS.filter((d) => d.label !== '0.3m未満').map((d) => h('li', {}, h('i', { style: `background:rgb(${d.rgb})` }), d.label)));
fill(h('h1', { textContent: '都心7区 浸水・避難ルート確認（試作）' }),
  p('住所を入れるか、地図をタップしてください。想定される浸水の深さと、避難先までの道を調べます。'),
  p(`対応：${WARD_NAMES}`, 'sub'),
  p('平時の確認用です。災害時は各区の避難情報に従ってください。', 'warn'));
const ready = getJson('./data/shelters.json', { cache: 'no-cache' }) // 更新した避難先がすぐ出るように、毎回新しいか確かめる
 
  .then(async (data) => {
    shelters = data.list;
    sources = data.sources;
    drawShelters();
    const r = await roadIndex;
    const aged = (date) => `${date}に取得${(Date.now() - new Date(date)) / 864e5 > 60 ? '（古くなっています。各区の最新情報を確かめてください）' : ''}`;
    $('dates').replaceChildren(
      ...sources.map((x) => h('li', { textContent: `${x.type}：${x.from}、${aged(x.date)}${x.own ? '（位置は東京都のデータ）' : ''}` })),
      h('li', { textContent: `道路：${r ? `${r.date}に取得` : '読み込めませんでした'}` }));
    const none = Object.entries(HAZARDS).flatMap(([k, { label }]) => {
      const miss = WARDS.filter((w) => !w.guide && !shelters.some((s) => s.ward === w.name && fits(s, k))).map((w) => w.name);
      return miss.length ? [`${label}用：${miss.join('・')}`] : [];
    });
    if (none.length) $('dates').append(h('li', { className: 'warn', textContent: `避難先を収録していない区　${none.join('／')}` }));
  })
  .catch((e) => console.error(e));
new ResizeObserver(() => map.invalidateSize()).observe($('map'));
