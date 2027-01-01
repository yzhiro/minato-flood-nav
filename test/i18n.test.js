import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LANGS, firstLang, plain } from '../mobile/src/i18n.js';
import { makeText, JA } from '../src/text.js';
import { DEPTHS, NONE } from '../src/hazard.js';
import { WARDS } from '../src/wards.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const places = JSON.parse(read('data/wards.json')).areas.map((a) => a.name);
const { ja, easy, en } = LANGS;

/** 関数の文も含めて、画面に出る文章をすべて作る */
function texts(T) {
  const out = [];
  const add = (key, v, ref) => {
    if (typeof v === 'function') {
      const arg = { join: [['A', 'B']], list: [['A', 'B']], got: ['2027-01-01'], missing: [[['K', 'W']]], type: ['W', T.typeAny, 'K'], skipped: ['x'] }[key] ?? ['1', '2', '3', '4'];
      out.push([key, v(...arg)]);
    } else if (Array.isArray(v)) v.forEach((x) => out.push([key, x]));
    else if (v && typeof v === 'object') for (const k of Object.keys(ref ?? v)) add(k, v[k]);
    else out.push([key, v]);
  };
  for (const k of Object.keys(ja)) add(k, T[k], ja[k]);
  return out;
}

test('3言語の項目がそろい、空の文章がない', () => {
  const mayBeEmpty = new Set(['note', 'facility', 'posTokyo', 'from', 'english']);
  for (const T of [easy, en]) {
    assert.deepEqual(Object.keys(T).sort(), Object.keys(ja).sort());
    assert.deepEqual(Object.keys(T.words).sort(), Object.keys(JA).sort());
    for (const k of Object.keys(ja)) assert.equal(typeof T[k], typeof ja[k], k);
  }
  for (const T of Object.values(LANGS)) for (const [k, v] of texts(T)) {
    assert.ok(mayBeEmpty.has(k) || v, k);
    assert.ok(!/undefined|null|NaN|\[object/.test(String(v)), `${k}: ${v}`);
  }
});

test('画面のコードとHTMLが使う項目が、辞書にすべてある', () => {
  const code = read('mobile/src/main.js');
  const keys = [...code.matchAll(/\b[Tt]\.([a-zA-Z]\w*)/g), ...read('mobile/index.html').matchAll(/data-(?:t|label)="(\w+)"/g)].map((m) => m[1]);
  assert.ok(keys.length > 80);
  for (const k of keys) assert.ok(k in ja, k);
});

test('やさしい日本語は、地名・出典などを除くすべての漢字に読みがながある', () => {
  const skip = new Set(['name', 'lang', 'placeholder', 'credit', 'creditEnd', 'attribution']);
  for (const [k, v] of texts(easy)) {
    if (skip.has(k)) continue;
    const left = String(v).replace(/[一-龥々]+《[ぁ-んー]+》/g, '');
    assert.ok(!/[一-龥《》]/.test(left), `${k}: ${v}`);
  }
  for (const w of [...WARDS.map((x) => x.name), ...places]) assert.match(easy.ward(w), /《.+》$/, w);
});

test('英語の文章に日本語が残らない', () => {
  const skip = new Set(['placeholder', 'notFoundNote', 'lang']);
  for (const [k, v] of texts(en)) if (!skip.has(k)) assert.ok(!/[ぁ-んァ-ヶ一-龥、。（）：]/.test(String(v)), `${k}: ${v}`);
  for (const w of places) assert.match(en.ward(w), /^[A-Z][a-z]+ City$/, w);
});

test('すべての深さと避難先データの種類に訳がある', () => {
  for (const { label } of [...DEPTHS, NONE]) {
    assert.notEqual(easy.depth(label), undefined);
    assert.ok(!/[一-龥ぁ-ん〜]/.test(en.depth(label)), label);
    assert.ok(!/[一-龥]/.test(easy.depth(label).replace(/[一-龥々]+《[^》]+》/g, '')), label);
  }
  const own = JSON.parse(read('data/ward-shelters.json')).sets;
  for (const [type, from] of [['区民避難所', '港区オープンデータ'], ['指定緊急避難場所', '国土地理院（各区が登録したデータ）'], ...own.map((s) => [s.type, s.from])]) {
    assert.ok(!/[一-龥]/.test(en.source(type) + en.from(from)), `${type} ${from} → ${en.from(from)}`);
    assert.notEqual(easy.source(type), type);
  }
});

test('危険なルートの注意は、どの言語でも同じ条件で出る', () => {
  const r = { distance: 2000, duration: 1500, flood: { wet: 50, deep: 20, unknown: false } };
  const other = { distance: 900, duration: 700 };
  for (const T of Object.values(LANGS)) {
    const X = makeText(T.words);
    assert.equal(X.floodText(r.flood).warn, true);
    assert.equal(X.routeNotes(r, other).length, 2);
    assert.equal(X.routeNotes({ ...r, distance: 900, flood: { wet: 0, deep: 0, unknown: false } }, other).length, 0);
  }
  assert.match(makeText(en.words).routeNotes(r, other)[0], /dangerous to walk.*Leave early.*higher floor/);
  assert.match(plain(makeText(easy.words).routeNotes(r, other)[0]), /歩くと あぶない.*早く 逃げて.*上の 階/);
});

test('最初の言語は、URL・前回の選択・端末の設定の順に決まる', () => {
  assert.equal(firstLang({ device: ['ja-JP', 'en'] }), 'ja');
  assert.equal(firstLang({ device: ['zh-CN', 'ja'] }), 'en');
  assert.equal(firstLang({ device: ['en-US'], saved: 'easy' }), 'easy');
  assert.equal(firstLang({ url: 'en', saved: 'easy', device: ['ja'] }), 'en');
  assert.equal(firstLang({ url: 'xx', saved: 'toString', device: ['ja'] }), 'ja');
});

test('避難する時期で、危険な道の注意が変わる', () => {
  const r = { distance: 540, duration: 480, flood: { wet: 340, deep: 250, unknown: false } };
  const safe = { ...r, flood: { wet: 0, deep: 0, unknown: false } };
  for (const T of Object.values(LANGS)) {
    const X = makeText(T.words);
    const [b, d, pc] = ['before', 'during', ''].map((w) => X.routeNotes(r, null, false, w));
    assert.deepEqual([b.length, d.length, pc.length], [1, 1, 1]);
    assert.equal(new Set([b[0], d[0], pc[0]]).size, 3);
    for (const w of ['before', 'during']) assert.deepEqual(X.routeNotes(safe, null, true, w), []);
  }
  assert.match(makeText(en.words).routeNotes(r, null, false, 'before')[0], /only before flooding starts.*If flooding has started, stay inside/);
  assert.match(makeText(en.words).routeNotes(r, null, false, 'during')[0], /^Part of this route is dangerous.*higher floor/);
});

test('浸水中の遠回りの注意では、早めの避難を勧めない', () => {
  const r = { distance: 2900, duration: 2400, flood: { wet: 690, deep: 170, unknown: false } };
  const other = { distance: 540, duration: 480 };
  const early = /早め|早く|early/;
  for (const T of Object.values(LANGS)) {
    const X = makeText(T.words);
    const during = X.routeNotes(r, other, false, 'during').map(plain);
    assert.equal(during.length, 2);
    for (const t of during) assert.ok(!early.test(t), t);
    assert.match(plain(X.routeNotes(r, other, false, 'before').at(-1)), early);
  }
});
