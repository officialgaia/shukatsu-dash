// 通知の文面と日本時間の計算の確認（web/data/plan.json を使う）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { morningMessage, sundayMessage, reminders, remindMessage } from '../src/notify.js';
import { jstNow } from '../src/dates.js';

const plan = JSON.parse(readFileSync(new URL('../../web/data/plan.json', import.meta.url)));

const tasks = [
  { id: 'a', week: '2026-11-30', side: 'tocho', text: '判断推理・空間把握', order: 2 },
  { id: 'b', week: '2026-11-30', side: 'tocho', text: '講義', order: 1, done: true },
  { id: 'c', week: '2026-11-30', side: 'minkan', text: '1社追加', order: 1 },
];

test('朝の通知：今週の残っている項目（都庁・民間）を1行で', () => {
  const m = morningMessage(plan, '2026-11-30', { tasks });
  assert.equal(m.title, '都庁まであと139日');
  assert.equal(m.body, '今週：判断推理・空間把握／民間：1社追加。今日も数的処理から');
  assert.equal(m.url, './#/home');
});

test('朝の通知：同期データに項目がなければ plan.json の都庁の項目', () => {
  assert.equal(morningMessage(plan, '2026-11-30').body, '今週：講義:憲法3・数的処理2、骨組み作り・判断推理・空間把握・AnkiDroidで憲法のカードを作り始める。今日も数的処理から');
  assert.equal(morningMessage(plan, '2027-04-18').title, '今日が本番。体調第一で');
});

test('朝の通知：全部済んだ週', () => {
  const all = tasks.map((t) => ({ ...t, done: true }));
  assert.equal(morningMessage(plan, '2026-11-30', { tasks: all }).body, '今週の項目はすべて済みです。今日も数的処理から');
});

test('朝の通知：判断ポイント・今週が期限の決めること・予定・近づいている予定', () => {
  const m = morningMessage(plan, '2027-04-13', {
    tasks: [],
    decisions: [{ title: '試験日を決める', due: '2027-04-18' }],
    events: [{ time: '10:00', title: '説明会', company: 'X社' }, { time: null, title: 'ES締切' }],
    reminders: [{ date: '2027-04-15', time: '13:00', title: '一次面接', company: 'Y社' }, { date: '2027-04-13', title: '説明会' }],
  });
  assert.equal(m.body, [
    '【最後の1週間】最後の1週間は専門記述の暗記に集中。骨組みを音読',
    '【決めること】試験日を決める（期限 4/18）',
    '今日の予定：10:00 X社：説明会、ES締切',
    '近づいている予定：4/15（2日後） 13:00 Y社：一次面接',
    '今日も数的処理から',
  ].join('\n'));
});

test('朝の通知：数的処理をずっと消していれば「今日も数的処理から」を付けない', () => {
  assert.equal(morningMessage(plan, '2026-11-30', { tasks, hidden: ['suuteki'] }).body, '今週：判断推理・空間把握／民間：1社追加');
  assert.equal(morningMessage(plan, '2026-11-30', { tasks: [], hidden: ['suuteki'] }).body, '今日もコツコツと');
});

test('plan が読めないときも送れる', () => {
  assert.deepEqual(morningMessage(null, '2026-11-24'), { title: '就活ボード', body: '今日も数的処理から', url: './#/home' });
});

test('予定のお知らせ：〇日前の設定と、当日・済み・設定なしの扱い', () => {
  const evs = [
    { id: 1, date: '2026-12-03', notifyDays: 2, title: 'A' },
    { id: 2, date: '2026-12-01', notifyDays: 0, title: 'B' },
    { id: 3, date: '2026-12-02', notifyDays: 1, title: 'C', done: true },
    { id: 4, date: '2026-12-02', notifyDays: null, title: 'D' },
    { id: 5, date: '2026-12-08', notifyDays: 7, title: 'E' },
  ];
  assert.deepEqual(reminders(evs, '2026-12-01').map((e) => e.id), [2, 1, 5]);
  assert.equal(remindMessage('2026-12-01', [{ date: '2026-12-01', title: 'B' }, { date: '2026-12-03', time: '10:00', title: 'A', company: 'Z社' }]).body, '今日 B\n12/3（2日後） 10:00 Z社：A');
});

test('日曜の通知：日曜ルーティンを案内し、来週の判断ポイントを添える', () => {
  const m = sundayMessage(plan, '2027-02-21');
  assert.equal(m.title, '日曜ルーティン');
  assert.equal(m.url, './#/home');
  assert.match(m.body, /^日曜ルーティンの時間です/);
  assert.match(m.body, /\n3\. 専門記述テーマのチェックを更新し、書けなかったテーマを翌週に回す/);
});

test('日本時間の計算（UTC 22:00 = 日本の翌朝 7:00）', () => {
  const r = jstNow(Date.UTC(2026, 10, 23, 22, 0)); // 2026-11-23 22:00 UTC
  assert.deepEqual(r, { day: '2026-11-24', minutes: 7 * 60, dow: 2 });
  const s = jstNow(Date.UTC(2026, 10, 29, 11, 0)); // 2026-11-29 11:00 UTC = 日曜 20:00 JST
  assert.deepEqual(s, { day: '2026-11-29', minutes: 20 * 60, dow: 0 });
});
