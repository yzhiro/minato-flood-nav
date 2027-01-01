// 国土地理院「指定緊急避難場所」（市町村が登録したデータ）から、災害の種類に合う避難先を読み込む
import { distance } from './geo.js';
import { WARDS, wardAt, inNamedWard } from './wards.js';

// 洪水用と高潮用は別のデータとして配信されている。地震用は混ぜない
export const GSI_LAYERS = { flood: { id: 'skhb01', flag: 'disaster1' }, hightide: { id: 'skhb03', flag: 'disaster3' } };
export const GSI_ZOOM = 10;

const first = (o, keys) => keys.map((k) => o[k]).find((v) => typeof v === 'string' && v.trim());

/** GeoJSON → 対象の区の避難先。項目名が想定と違えば、黙って進めず止める */
export function toGsiShelters(json, kind, areas) {
  if (json?.type !== 'FeatureCollection' || !Array.isArray(json.features)) throw new Error('避難場所データの形式が変わっています');
  const out = [];
  for (const f of json.features) {
    const q = f.properties ?? {};
    const [lon, lat] = f.geometry?.coordinates ?? [];
    if (f.geometry?.type !== 'Point' || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const name = first(q, ['name', '施設・場所名', '施設名', '名称']);
    const address = first(q, ['address', '住所', '所在地']) ?? '';
    if (!name) throw new Error(`避難場所の名前の項目が見つかりません（項目名: ${Object.keys(q).join(', ')}）`);
    const flag = q[GSI_LAYERS[kind].flag];
    if (flag !== undefined && String(flag) !== '1') continue; // この災害には対応していない
    const ward = WARDS.find((w) => address.includes(w.name))?.name ?? (/[市区町村]/.test(address) ? null : wardAt({ lon, lat }, areas, 50));
    // 住所の区と座標の区が食い違うものは、場所が信用できないため使わない
    if (!ward || !inNamedWard({ lon, lat }, ward, areas)) continue;
    out.push({ ward, name: name.normalize('NFKC').trim(), address: address.normalize('NFKC').trim(), lat, lon,
      closed: /使用不可|工事中|休止|閉鎖/.test(`${name}${q.remarks ?? ''}${q['備考'] ?? ''}`.normalize('NFKC')) });
  }
  return out;
}

/** 洪水用と高潮用を1つにまとめ、同じ施設にはkindsで両方を持たせる */
export function mergeKinds(byKind) {
  const map = new Map();
  for (const [kind, list] of Object.entries(byKind)) {
    for (const s of list) {
      const key = `${s.ward}|${s.name}|${s.lat.toFixed(4)}|${s.lon.toFixed(4)}`;
      if (!map.has(key)) map.set(key, { ...s, kinds: [] });
      const t = map.get(key);
      if (!t.kinds.includes(kind)) t.kinds.push(kind);
      t.closed ||= s.closed;
    }
  }
  return [...map.values()];
}

// 施設の種類を表す言葉を除いた、名前の固有の部分
const core = (name) => name.normalize('NFKC').replace(/小・中学校|小学校|中学校|学園|いきいきプラザ|子ども中高生プラザ|区民センター|複合施設|仮校舎|等|旧|港区|[()・\s]/g, ' ');
const sameName = (a, b) => {
  if (a.normalize('NFKC') === b.normalize('NFKC')) return true; // 「芝小学校」のように固有の部分が1文字のもの
  const [x, y] = [core(a), core(b)];
  for (let i = 0; i + 2 <= x.length; i++) if (!x.slice(i, i + 2).includes(' ') && y.includes(x.slice(i, i + 2))) return true;
  return false;
};

/** 区民避難所が、国のデータでどの災害用に登録されているか。なければ空 */
export function kindsOf(s, registered) {
  const hit = registered.filter((g) => distance(s, g) <= 60 && sameName(s.name, g.name));
  return Object.keys(GSI_LAYERS).filter((k) => hit.some((g) => g.kinds.includes(k)));
}

/** スマホ版が読む形。港区は区民避難所のうち、国のデータにその災害用の登録があるもの、ほかの区は指定緊急避難場所を使う */
export function combine(minato, gsi, local = null) {
  const sources = [{ type: '区民避難所', from: '港区オープンデータ', date: minato.date }];
  const registered = gsi?.list.filter((g) => g.ward === '港区') ?? [];
  const list = minato.list.map((s) => ({ ward: '港区', type: 0, ...s, ...(registered.length ? { kinds: kindsOf(s, registered) } : {}) }));
  if (gsi) {
    sources.push({ type: '指定緊急避難場所', from: '国土地理院（各区が登録したデータ）', date: gsi.date });
    list.push(...gsi.list.filter((s) => s.ward !== '港区').map((s) => ({ type: 1, ...s })));
  }
  // 国のデータに登録がない区は、区の公式の一覧から作ったもので補う。登録されたら国のデータを使う
  for (const set of local?.sets ?? []) {
    const kinds = set.kinds.filter((k) => !list.some((s) => s.ward === set.ward && s.kinds?.includes(k)));
    if (!kinds.length) continue;
    const type = sources.push({ type: set.type, from: set.from, date: set.date, url: set.url, own: true }) - 1;
    list.push(...set.list.map((s) => ({ type, ward: set.ward, closed: false, kinds, ...s })));
  }
  return { sources, list };
}

/** その災害の避難先か。kindsがないものは両方に使う */
export const fits = (s, kind) => !s.kinds || s.kinds.includes(kind);
