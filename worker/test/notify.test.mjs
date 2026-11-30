// 通知の文面と日本時間の計算の確認（web/data/plan.json を使う）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { morningMessage, sundayMessage } from '../src/notify.js';
import { jstNow } from '../src/dates.js';

const plan = JSON.parse(readFileSync(new URL('../../web/data/plan.json', import.meta.url)));

test('朝の通知：今週のテーマと民間を1〜2行で', () => {
  const m = morningMessage(plan, '2026-11-30');
  assert.equal(m.title, '都庁まであと139日');
  assert.equal(m.body, '今週：講義:憲法3・数的処理2、骨組み作り・判断推理・空間把握・AnkiDroidで憲法のカードを作り始める／民間：早期選考4社の日程確認・1社追加。今日も数的処理から');
  assert.equal(m.url, './#/home');
});

test('朝の通知：判断ポイントの週は先頭に入る', () => {
  const m = morningMessage(plan, '2027-02-23');
  assert.match(m.body, /^【判断の週】2月下旬に、本命3科目が書けるか判断/);
  assert.match(m.body, /今日も数的処理から$/);
});

test('朝の通知：民間がない週・試験当日・試験後', () => {
  assert.equal(morningMessage(plan, '2027-04-06').body, '今週：全テーマ2周目の続き・時事の最終確認・論文のネタ帳見直し。今日も数的処理から');
  assert.equal(morningMessage(plan, '2027-04-18').title, '今日が本番。体調第一で');
  assert.match(morningMessage(plan, '2027-04-20').body, /民間を本格再開/);
});

test('朝の通知：今日の予定を時刻つきで入れる', () => {
  const m = morningMessage(plan, '2026-11-30', [{ time: '10:00', title: '説明会' }, { time: null, title: 'ES締切' }]);
  assert.match(m.body, /^今日の予定：10:00 説明会、ES締切\n今週：/);
});

test('朝の通知：数的処理をずっと消していれば「今日も数的処理から」を付けない', () => {
  const m = morningMessage(plan, '2026-11-30', [], ['suuteki']);
  assert.equal(m.body, '今週：講義:憲法3・数的処理2、骨組み作り・判断推理・空間把握・AnkiDroidで憲法のカードを作り始める／民間：早期選考4社の日程確認・1社追加');
});

test('plan が読めないときも送れる', () => {
  assert.deepEqual(morningMessage(null, '2026-11-24'), { title: '就活ボード', body: '今日も数的処理から', url: './#/home' });
});

test('日曜の通知：日曜ルーティンを案内し、来週の判断ポイントを添える', () => {
  const m = sundayMessage(plan, '2027-02-21');
  assert.equal(m.title, '日曜ルーティン');
  assert.equal(m.url, './#/home');
  assert.match(m.body, /^日曜ルーティンの時間です/);
  assert.match(m.body, /\n4\. 専門記述テーマのチェックを更新し、書けなかったテーマを翌週に回す/);
  assert.match(m.body, /来週は【判断の週】/);
});

test('日本時間の計算（UTC 22:00 = 日本の翌朝 7:00）', () => {
  const r = jstNow(Date.UTC(2026, 10, 23, 22, 0)); // 2026-11-23 22:00 UTC
  assert.deepEqual(r, { day: '2026-11-24', minutes: 7 * 60, dow: 2 });
  const s = jstNow(Date.UTC(2026, 10, 29, 11, 0)); // 2026-11-29 11:00 UTC = 日曜 20:00 JST
  assert.deepEqual(s, { day: '2026-11-29', minutes: 20 * 60, dow: 0 });
});
