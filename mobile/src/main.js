import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';
import { HAZARDS, DEPTHS, NONE, DIRECT, MAX_ZOOM, source, tileUrl, depthAt, depthAround, depthNear } from '../../src/hazard.js';
import { distance } from '../../src/geo.js';
import { AREA, WARDS, wardAt, wardInfo, pickAddresses } from '../../src/wards.js';
import { fits } from '../../src/gsi-shelters.js';
import { areas } from '../../data/wards.json';
import { chooseShelters, firstRoute } from '../../src/plan.js';
import { buildGraph, planRoutes, routeBox } from '../../src/roads.js';
import { cellsInBox, mergeCells } from '../../src/tiles.js';
import { makeText, isRisky } from '../../src/text.js';
import { LANGS, firstLang, rich, plain } from './i18n.js';

source.bases = import.meta.env.DEV ? [DIRECT, '/api/hazard'] : [DIRECT];
source.zoom = 16;

const $ = (id) => document.getElementById(id);

/* ---------- 言語 ---------- */
// 保存できない設定のブラウザでも動くようにする
const store = {
  get: () => { try { return localStorage.getItem('lang'); } catch { return null; } },
  set: (v) => { try { localStorage.setItem('lang', v); } catch { /* 次回は端末の設定に従う */ } },
};
let lang = firstLang({ url: new URLSearchParams(location.search).get('lang'), saved: store.get(), device: navigator.languages ?? [navigator.language] });
let T = LANGS[lang];
let X = makeText(T.words);

// textは読みがなの印《》を含む文章
const h = (tag, { text, ...props } = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  if (text !== undefined) e.append(...rich(text));
  e.append(...kids.filter(Boolean));
  return e;
};
// 結果欄を差し替える。条件に合わず空になった項目（false・0など）は表示しない
const fill = (...kids) => $('result').replaceChildren(...kids.filter(Boolean));
const p = (text, className = '') => h('p', { text, className });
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
  grip.lastChild.replaceChildren(...rich(open ? T.close : T.open));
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
const baseLayer = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
  maxZoom: 18, opacity: 0.7, });
const hazardLayer = L.tileLayer(tileUrl('flood', DIRECT), {
  opacity: 0.65, maxZoom: 18, maxNativeZoom: MAX_ZOOM, bounds,
});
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
let when = 'before'; // 避難する時期。beforeは浸水の前、duringは浸水中
let slow = false; // ゆっくり歩く人（高齢者・子ども連れなど）
let origin = null;
let again = () => start(); // 今の画面を描き直す（言語を切り替えたとき）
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
const typeText = (s, k) => {
  const set = sources[s.type];
  const text = T.type(T.ward(s.ward), set?.type ?? T.typeAny, s.kinds && !set?.own ? T[k] : '');
  const kind = T.facility(s.name); // 施設名は看板と照らせるよう日本語のまま出し、種類だけ訳して添える
  return kind ? `${kind}${T.english ? '. ' : '・'}${text}` : text;
};
const depthText = (d) => T.depth(d.label);
// 避難先の印の周り（約50m）の浸水想定。0.5m以上か、ゆっくり歩く人で着色があるときは目立たせる
const edgeRisky = (d) => d?.rank >= 2 || (slow && d?.rank > 0);
const edgeText = (d) => (!d ? T.edgeUnknown : d.rank ? T.edge(depthText(d)) : '');

async function showShelter(i) {
  const s = shelters[i];
  const k = kind;
  const id = ++job;
  lines.clearLayers();
  const head = [h('h1', { text: s.name, lang: 'ja' }), p(typeText(s, k), 'sub'), h('p', { text: s.address ?? '', className: 'sub', lang: 'ja' })];
  again = () => showShelter(i);
  fill(...head, p(T.checking, 'sub'));
  const d = await rate(i, k);
  const edge = d?.rank === 0 ? await depthNear(k, s) : NONE; // 印の位置が想定の中なら、それだけを伝える
  if (id !== job) return;
  drawShelters();
  fill(...head,
    p(T.siteDepth(T[k], d ? depthText(d) : T.unknownDepth), d && !d.rank ? '' : 'warn'),
    edgeText(edge) && p(edgeText(edge), edgeRisky(edge) ? 'warn' : 'sub'),
    edgeRisky(edge) && p(T.edgeNote, 'warn'),
    s.closed && p(T.closed, 'warn'),
    d?.rank > 0 && p(T.siteWet, 'sub'));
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
  // 言語・現在地のボタンに避難先が隠れないよう、地図に余裕があれば下も空ける
  const bottom = map.getSize().y > 480 ? 135 : 45;
  map.fitBounds(b, { paddingTopLeft: [30, 177], paddingBottomRight: [30, bottom], maxZoom: 17, animate: false });
}

const spans = (r) => {
  const f = X.floodText(r.flood, slow);
  return [h('span', { text: X.walkText(r) }), h('span', { text: f.text, className: f.warn ? 'warn' : '' })];
};

/* ---------- 調べる ---------- */
const wardNames = (names) => T.join(names.map((w) => T.ward(w)));
const allWards = () => wardNames(WARDS.map((w) => w.name));
// 英語の画面では、区の英語ページがあればそちらを開く。なければ日本語のページだと明示する
const wardLink = (w) => h('p', {}, h('a', { href: (T.english && w.en) || w.url, target: '_blank', rel: 'noopener', text: T.wardSite(T.ward(w.name), Boolean(w.en)) }));
const labelOf = (o) => (o.at ? T[o.at] : o.label);
async function search(o, { zoom = true } = {}) {
  const id = ++job;
  const k = kind;
  origin = o;
  again = () => search(o, { zoom: false });
  lines.clearLayers();
  here.clearLayers();
  L.circleMarker([o.lat, o.lon], { pane: 'marks', radius: 10, color: '#fff', weight: 3, fillColor: '#0b4f8a', fillOpacity: 1, interactive: false }).addTo(here);
  if (o.accuracy > 30) L.circle([o.lat, o.lon], { radius: o.accuracy, color: '#0b4f8a', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(here);
  const place = o.ward ?? wardAt(o, areas); // 住所で調べたときは、住所の区を優先する
  const ward = wardInfo(place);
  if (!ward) {
    fill(h('h1', { text: place ? T.outWard(T.ward(place)) : T.outside }), p(T.covered(allWards())));
    return;
  }
  if (zoom) map.setView([o.lat, o.lon], 16, { animate: false }); // 動きの途中だと、次のfitBoundsが効かない
  const where = p(T.at(labelOf(o), T[k]), 'sub');
  fill(where, p(T.checking));

  const [depth, around] = await Promise.all([depthAt(k, o), depthAround(k, o, 30)]);
  if (id !== job) return;
  const head = [where];
  const pick = p('', 'pick');
  const setPick = (text) => pick.replaceChildren(...rich(text)); // 広げなくても、選んだ避難所と徒歩時間が見えるようにする
  const caution = [];
  const notes = [];
  if (!depth) {
    head.push(h('h1', { text: T.noDepth, className: 'warn' }));
    notes.push(p(T.noDepthNote));
  } else if (!depth.rank && around?.rank) {
    // 1点だけの「着色なし」で安心させないよう、近くの想定を見出しにする
    head.push(h('h1', { text: T.nearDepth(depthText(around)), className: 'warn' }));
    caution.push(p(T.nearNote, 'sub'));
  } else if (!depth.rank) {
    head.push(h('h1', { text: T.dry }));
    caution.push(p(T.dryNote, 'sub'));
  } else head.push(h('h1', { text: T.isDepth(depthText(depth)), className: depth.rank >= 2 ? 'warn' : '' }));
  head.push(pick);
  if (depth?.rank && around?.max > depth.max) head.push(p(T.aroundDepth(depthText(around)), 'warn'));
  else if (depth && !around) head.push(p(T.aroundUnknown, 'warn'));
  if (o.address) notes.push(p(T.addressNote, 'sub'));
  if (o.accuracy > 30) notes.push(p(T.accuracy(Math.round(o.accuracy)), 'sub'));

  head.push(...caution);

  if (ward.guide) {
    const dry = depth?.rank === 0 && around?.rank === 0; // ここ自体が浸水想定の外
    const now = when === 'during' && !dry; // もう浸水しているかもしれないときは、外への移動を勧めない
    setPick(dry ? T.guideDry : now ? T.guideNow : T.guidePick);
    return fill(...head,
      h('h2', { text: T.guideTitle(T.ward(ward.name)) }),
      p(T.guideWhy),
      h('ul', { className: 'plain' },
        !now && h('li', { text: dry ? T.guideStay : T.guideGo }),
        !dry && !now && h('li', { text: T.guideWhere }),
        h('li', { text: T.guideUp })),
      h('p', {}, h('a', { href: (T.english && ward.guideEn?.[k]) || ward.guide, target: '_blank', rel: 'noopener', text: T.guideMap(T.ward(ward.name)) })),
      ...notes);
  }

  const busy = p(T.routing, 'sub');
  fill(...head, busy, ...notes);
  await ready;
  if (!shelters.length) return id === job && fill(...head, p(T.noShelters, 'warn'), ...notes);

  // 出発地の区のデータがないときは、遠い他区の避難先を勧めず、区の案内だけを示す
  if (!shelters.some((s) => s.ward === ward.name && fits(s, k))) {
    setPick(T.missPick(T.ward(ward.name)));
    return fill(...head,
      h('h2', { text: T.missTitle(T.ward(ward.name), T[k]) }),
      p(T.missNote),
      wardLink(ward),
      ...notes);
  }

  const { candidates, skipped, near, unregistered } = await findShelters(o, k);
  const others = unregistered.length > 0 && p(T.others(T[k], T.list(unregistered.map((s) => s.name))), 'sub');
  if (id !== job) return;
  drawShelters();
  if (!candidates.length) {
    return fill(...head,
      p(near.length && near.every((s) => !s.depth) ? T.sitesUnknown : T.tooFar(FAR / 1000), 'warn'),
      p(T.tooFarNote),
      wardLink(ward),
      near.length > 0 && h('h2', { text: T.nearTitle }),
      near.length > 0 && p(T.nearSub, 'sub'),
      near.length > 0 && h('ul', { className: 'plain' }, ...near.map((s) => h('li', { text: T.nearItem(s.name, T.ward(s.ward), X.meters(s.direct), s.depth ? T.expected(depthText(s.depth)) : T.depthUnknown) }))),
      others,
      ...notes);
  }

  const depthFn = (q) => depthAt(k, q);
  const edges = Promise.all(candidates.map((s) => depthNear(k, s)));
  let plans = candidates.map(() => null);
  try {
    const g = await loadRoads(routeBox([o, ...candidates]));
    if (g) plans = await planRoutes(g, o, candidates, k, depthFn, { slow });
  } catch (e) {
    console.error(e);
  }
  const edge = await edges;
  if (id !== job) return;
  const list = candidates.map((s, i) => ({ ...s, edge: edge[i], ...plans[i] }));
  // 浸水の前は早く着く順、浸水中は浸水区間の少なさも含めた順
  const first = (s) => firstRoute(s, when);
  if (list.every((s) => s.shortest)) list.sort((a, b) => (when === 'before' ? first(a).distance - first(b).distance : a.burden - b.burden));

  const ul = h('ul', { className: 'places' });
  const select = (s, li, fit = true) => {
    ul.querySelectorAll('.place').forEach((x) => {
      x.firstChild.setAttribute('aria-pressed', String(x === li));
      x.querySelectorAll('.routes, .note').forEach((e) => e.remove());
    });
    const note = (r, other) => {
      li.querySelectorAll('.note').forEach((e) => e.remove());
      const texts = r ? X.routeNotes(r, other, slow, when) : [];
      if (edgeRisky(s.edge)) texts.push(T.edgeNote);
      li.append(...texts.map((t) => p(t, 'note warn')));
    };
    const label = (r) => {
      const risky = r && isRisky(r.flood, slow);
      pick.classList.toggle('warn', Boolean(risky));
      setPick(`${risky ? (when === 'before' ? T.riskyBefore : T.risky) : ''}${r ? X.walkText(r) : T.straight(X.meters(s.direct))} → ${s.name}`);
    };
    label(first(s));
    if (!s.shortest) {
      note(null);
      return drawRoute({ coords: [[o.lon, o.lat], [s.lon, s.lat]] }, null, { straight: true, fit });
    }
    if (!s.avoid) {
      li.append(p(X.noAvoidText(s.shortest.flood), 'routes'));
      note(s.shortest);
      return drawRoute(s.shortest, null, { fit });
    }
    const pair = [[X.avoidLabel(s.avoid), s.avoid, s.shortest], [T.shortest, s.shortest, s.avoid]];
    if (first(s) === s.shortest) pair.reverse();
    const opts = pair.map(([title, r, other]) => {
      const b = h('button', { type: 'button' }, h('strong', { text: title }), ...spans(r));
      b.onclick = () => { show(b, r, other, false); if (!wide.matches) openSheet(false); };
      return [b, r, other];
    });
    const show = (b, r, other, f) => {
      opts.forEach(([x]) => x.setAttribute('aria-pressed', String(x === b)));
      label(r);
      note(r, other);
      drawRoute(r, other, { fit: f });
    };
    li.append(h('div', { className: 'routes', role: 'group', ariaLabel: plain(T.routePick) }, ...opts.map(([b]) => b)));
    show(...opts[0], fit);
  };
  for (const s of list) {
    const r = first(s);
    const b = h('button', { type: 'button' }, h('strong', { text: s.name, lang: 'ja' }), h('span', { text: typeText(s, k), className: 'sub' }),
      ...(r ? spans(r) : [h('span', { text: T.noRoute(X.meters(s.direct)) })]),
      edgeText(s.edge) && h('span', { text: edgeText(s.edge), className: edgeRisky(s.edge) ? 'warn' : 'sub' }));
    const li = h('li', { className: 'place' }, b);
    b.onclick = () => select(s, li);
    ul.append(li);
  }
  fill(...head, h('h2', { text: T.listTitle }), ul,
    skipped.length > 0 && p(T.skipped(T.list(skipped.map((s) => T.skippedItem(s.name, s.depth ? depthText(s.depth) : T.depthUnknown)))), 'sub'),
    others,
    ...notes);
  select(list[0], ul.firstChild);
}

/* ---------- 操作 ---------- */
map.on('click', (e) => search({ lat: e.latlng.lat, lon: e.latlng.lng, at: 'point' }, { zoom: false }));

document.querySelectorAll('input[name=kind]').forEach((r) =>
  r.addEventListener('change', () => {
    kind = r.value;
    hazardLayer.setUrl(tileUrl(kind, DIRECT));
    drawShelters();
    if (origin) search(origin, { zoom: false });
  }));

document.querySelectorAll('input[name=when]').forEach((r) =>
  r.addEventListener('change', () => {
    when = r.value;
    if (origin) search(origin, { zoom: false });
  }));

$('slow').addEventListener('change', (e) => {
  slow = e.target.checked;
  if (origin) search(origin, { zoom: false });
});

$('locate').addEventListener('click', () => {
  if (!isSecureContext || !navigator.geolocation) {
    return say((t) => [t.geoNo, t.geoNoNote]);
  }
  const id = ++job;
  $('locate').disabled = true;
  again = () => fill(p(T.locating));
  again();
  navigator.geolocation.getCurrentPosition(
    ({ coords: c }) => {
      $('locate').disabled = false;
      if (id === job) search({ lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, at: 'here' });
    },
    (e) => {
      $('locate').disabled = false;
      if (id !== job) return;
      say((t) => [t.geoFail, e.code === 1 ? t.geoDenied : t.geoWeak]);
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
  again = () => fill(p(T.finding));
  again();
  // 「港区」だけでは他県の同名の区も当たるため、区名で始まる入力には「東京都」を補う
  const word = encodeURIComponent(WARDS.some((w) => q.startsWith(w.name)) ? `東京都${q}` : q);
  let found = null;
  for (const url of ADDRESS) {
    try { found = await getJson(`${url}?q=${word}`); break; } catch (err) { console.error(err); }
  }
  if (id !== job) return;
  if (!Array.isArray(found)) return say((t) => [t.searchDown, t.searchDownNote]);
  const hits = pickAddresses(found, areas);
  if (!hits.length) return say((t) => [t.notFound, t.notFoundNote, t.covered(allWards())]);
  const go = ({ lon, lat, title, ward }) => search({ lon, lat, ward, label: title, address: true });
  if (hits.length === 1) return go(hits[0]);
  // 同じ町名が複数の区にあるときは、勝手に決めずに選んでもらう
  again = () => fill(h('h1', { text: T.which }), h('ul', { className: 'places' }, ...hits.map((x) => h('li', {},
    h('button', { type: 'button', onclick: () => go(x) }, h('strong', { text: x.title, lang: 'ja' }))))));
  again();
});

/* ---------- 起動と言語の切り替え ---------- */
// 見出しと説明だけの画面
function say(words) {
  again = () => { const [title, ...rest] = words(T); fill(h('h1', { text: title }), ...rest.map((x) => p(x))); };
  again();
}
function start() {
  fill(h('h1', { text: T.title }), p(T.start), p(T.startWarn, 'warn'), p(T.target(allWards()), 'sub'));
}

let roadsDate; // 読み込み前はundefined、失敗ならnull
function drawDates() {
  if (!sources.length) return;
  const aged = (date) => T.got(date) + ((Date.now() - new Date(date)) / 864e5 > 60 ? T.old : '');
  $('dates').replaceChildren(
    ...sources.map((x) => h('li', { text: T.sourceLine(T.source(x.type), T.from(x.from), aged(x.date)) + (x.own ? T.posTokyo : '') })),
    h('li', { text: T.roads(roadsDate ? T.got(roadsDate) : T.roadsFail) }));
  const none = Object.keys(HAZARDS).flatMap((k) => {
    const miss = WARDS.filter((w) => !w.guide && !shelters.some((s) => s.ward === w.name && fits(s, k))).map((w) => w.name);
    return miss.length ? [[T[k], wardNames(miss)]] : [];
  });
  if (none.length) $('dates').append(h('li', { className: 'warn', text: T.missing(none) }));
}

function applyLang() {
  document.documentElement.lang = T.html;
  document.documentElement.classList.toggle('easy', lang === 'easy');
  document.title = plain(T.title);
  document.querySelectorAll('[data-t]').forEach((e) => e.replaceChildren(...rich(T[e.dataset.t])));
  document.querySelectorAll('[data-label]').forEach((e) => e.setAttribute('aria-label', plain(T[e.dataset.label])));
  $('address').placeholder = plain(T.placeholder);
  $('lang').setAttribute('aria-label', plain(T.lang));
  $('lang').value = lang;
  $('note').replaceChildren(...rich(T.note));
  grip.lastChild.replaceChildren(...rich(sheet.classList.contains('open') ? T.close : T.open));
  $('legend').replaceChildren(...DEPTHS.filter((d) => d.label !== '0.3m未満').map((d) => h('li', {}, h('i', { style: `background:rgb(${d.rgb})` }), h('span', { text: depthText(d) }))));
  // 地図の出典は、層を入れ直すと新しい言語で表示される
  const [gsi, portal] = T.attribution;
  for (const layer of [baseLayer, hazardLayer]) layer.remove();
  baseLayer.options.attribution = `<a href="https://maps.gsi.go.jp/development/ichiran.html">${gsi}</a>`;
  hazardLayer.options.attribution = `<a href="https://disaportal.gsi.go.jp/">${portal}</a>, <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>`;
  baseLayer.addTo(map);
  hazardLayer.addTo(map);
  drawDates();
  again();
}
$('lang').append(...Object.entries(LANGS).map(([value, { name, html }]) => h('option', { value, text: name, lang: html })));
$('lang').addEventListener('change', (e) => {
  lang = e.target.value;
  T = LANGS[lang];
  X = makeText(T.words);
  store.set(lang);
  // URLで言語を指定して開いたときも、次からは選び直した言語にする
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  history.replaceState(null, '', url);
  applyLang();
});

const ready = getJson('./data/shelters.json', { cache: 'no-cache' }) // 更新した避難先がすぐ出るように、毎回新しいか確かめる
  .then(async (data) => {
    shelters = data.list;
    sources = data.sources;
    drawShelters();
    roadsDate = (await roadIndex)?.date ?? null;
    drawDates();
  })
  .catch((e) => console.error(e));
applyLang();
new ResizeObserver(() => map.invalidateSize()).observe($('map'));
