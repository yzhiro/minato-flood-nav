// PC版とスマホ版で共通の表示文
export const meters = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `約${Math.max(10, Math.round(m / 10) * 10)}m`);

export const walkText = (r) => `徒歩 ${Math.ceil(r.duration / 60)}分・${meters(r.distance)}`;

/** 経路の浸水区間の説明。warnは目立たせるべきもの */
export function floodText({ wet, deep, unknown }) {
  const shallow = wet - deep;
  const text = unknown ? '浸水想定を確認できない区間があります'
    : wet < 1 ? '浸水想定の着色なし'
    : `浸水想定の区間：${[deep >= 1 && `0.5m以上が${meters(deep)}`, shallow >= 1 && `0.5m未満が${meters(shallow)}`].filter(Boolean).join('、')}`;
  return { text, warn: unknown || deep >= 1 };
}

export const avoidLabel = (r) => (r.flood.wet < 1 ? '浸水を避ける' : '浸水区間を減らす');

export const noAvoidText = (f) =>
  f.unknown ? '浸水想定を確認できない区間があるため、ルートを比較できません。'
  : f.wet < 1 ? '最短ルートに浸水想定の着色はありません。'
  : '浸水想定の区間を今より減らせる道は見つかりませんでした。';
