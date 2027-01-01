// PC版とスマホ版で共通の表示文。判断はここに置き、言葉（W）だけを言語ごとに差し替える
export const JA = {
  meters: (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `約${Math.max(10, Math.round(m / 10) * 10)}m`),
  walk: (min, dist) => `徒歩 ${min}分・${dist}`,
  segUnknown: '浸水想定を確認できない区間があります',
  segNone: '浸水想定の着色なし',
  seg: (deep, shallow) => `浸水想定の区間：${[deep && `0.5m以上が${deep}`, shallow && `0.5m未満が${shallow}`].filter(Boolean).join('、')}`,
  avoid: '浸水を避ける',
  reduce: '浸水区間を減らす',
  cmpUnknown: '浸水想定を確認できない区間があるため、ルートを比較できません。',
  cmpNone: '最短ルートに浸水想定の着色はありません。',
  cmpSame: '浸水想定の区間を今より減らせる道は見つかりませんでした。',
  danger: '徒歩では危険な区間があります。浸水前の早めの避難か、建物の上の階への避難も考えてください。',
  beforeOnly: '途中に、浸水すると危険な区間があります。この道は、浸水が始まる前だけ使ってください。始まっていたら、外へ出ず、建物の上の階へ移ることを考えてください。',
  dangerNow: '徒歩では危険な区間があります。外へ出ず、建物の上の階へ移ることを先に考えてください。',
  unsure: '浸水想定を確認できない区間があります。公式のハザードマップで確かめてください。',
  longer: (dist, min) => `最短より${dist}（約${min}分）長い道です。歩いている間に浸水が広がるおそれがあるため、早めの避難が前提です。`,
  longerNow: (dist, min) => `最短より${dist}（約${min}分）長い道です。歩いている間に浸水が広がるおそれがあります。`,
};

/** そのルートに、徒歩では危険とみなす区間があるか */
export const isRisky = (f, slow = false) => f.unknown || f.deep >= 1 || (slow && f.wet >= 1);

export function makeText(W) {
  const { meters } = W;
  return {
    meters,
    walkText: (r) => W.walk(Math.ceil(r.duration / 60), meters(r.distance)),
    /** 経路の浸水区間の説明。warnは目立たせるべきもの */
    floodText({ wet, deep, unknown }, slow = false) {
      const shallow = wet - deep;
      const text = unknown ? W.segUnknown : wet < 1 ? W.segNone
        : W.seg(deep >= 1 ? meters(deep) : '', shallow >= 1 ? meters(shallow) : '');
      return { text, warn: unknown || deep >= 1 || (slow && wet >= 1) };
    },
    avoidLabel: (r) => (r.flood.wet < 1 ? W.avoid : W.reduce),
    noAvoidText: (f) => (f.unknown ? W.cmpUnknown : f.wet < 1 ? W.cmpNone : W.cmpSame),
    /** 選んだルートに添える注意。otherは比較相手（最短ルート）。whenは避難する時期（before・during）で、PC版では指定しない */
    routeNotes(r, other, slow = false, when = '') {
      const notes = [];
      if (r.flood.deep >= 1 || (slow && r.flood.wet >= 1)) notes.push({ before: W.beforeOnly, during: W.dangerNow }[when] ?? W.danger);
      else if (r.flood.unknown) notes.push(W.unsure);
      const extra = other ? r.distance - other.distance : 0;
      if (extra >= 300 && r.distance >= other.distance * 1.5) {
        notes.push((when === 'during' ? W.longerNow : W.longer)(meters(extra), Math.round((r.duration - other.duration) / 60)));
      }
      return notes;
    },
  };
}

export const { meters, walkText, floodText, avoidLabel, noAvoidText, routeNotes } = makeText(JA);
