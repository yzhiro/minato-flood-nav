// 港区オープンデータ「防災施設・避難場所」から区民避難所を読み込む

/** 引用符・改行入りに対応した最小限のCSV読み取り */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function decode(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('shift_jis').decode(buf);
  }
}

export function toShelters(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  const h = rows.findIndex((r) => r.some((c) => c.trim() === '緯度'));
  if (h < 0) throw new Error('避難所データの形式が変わっています');
  const head = rows[h].map((c) => c.trim());
  const col = (name) => head.indexOf(name);
  const [iName, iAddr, iLat, iLon] = ['ページタイトル', '所在地', '緯度', '経度'].map(col);
  if ([iName, iAddr, iLat, iLon].some((i) => i < 0)) throw new Error('避難所データの列が変わっています');
  return rows
    .slice(h + 1)
    // 「⼯事中」のように見た目が同じ別の文字が混ざるため、NFKCでそろえてから判定する
    .map((r) => ({ r, title: (r[iName] || '').normalize('NFKC').trim() }))
    .filter(({ title }) => title.includes('区民避難所'))
    .map(({ r, title }) => ({
      name: title.replace(/^\d+\s*\.\s*/, '').replace(/\(区民避難所\).*$/, '').trim(),
      address: (r[iAddr] || '').trim(),
      lat: parseFloat(r[iLat]),
      lon: parseFloat(r[iLon]),
      closed: /使用不可|工事中|休止|閉鎖/.test(title),
    }))
    .filter((s) => s.lat > 35 && s.lat < 36 && s.lon > 139 && s.lon < 140);
}

export async function loadShelters() {
  const res = await fetch('/api/shelters');
  if (!res.ok) throw new Error(`避難所データ: ${res.status}`);
  const list = toShelters(decode(await res.arrayBuffer()));
  if (!list.length) throw new Error('避難所データが0件でした');
  return list;
}
