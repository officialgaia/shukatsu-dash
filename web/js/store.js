// データ保存。まず端末（localStorage）に保存し、sync.js が Worker と同期する。
// レコードごとに更新時刻 u（ミリ秒）を持ち、同期では新しい方が勝つ。削除は del フラグで残す。
//
// 形：
//   daily:      { 'YYYY-MM-DD': { suuteki: bool, tac: bool, u } }
//   hours:      { 'YYYY-MM-DD': { h: number, tags: string[], u } }
//   weekChecks: { '<週開始>:<tocho|minkan|other>:<番号>': { v: bool, u } }
//   companies:  { '<id>': { id, name, rank, stage, memo, u, del? } }
//   events:     { '<id>': { id, date, time, title, memo, done?, u, del? } }  … 予定
//   prefs:      { dailyChecks: { hidden: ['tac', ...], u } }  … 端末をまたいで共有する設定
//   profile:    { policy: { public: [...], private: [...], insurance: [...], u } }  … 個人的な方針（公開ファイルには置かない）
//   routine:    { '<日曜の日付>:<番号>': { v, u } }  … 日曜ルーティンのチェック
//   periods:    { '<id>': { id, name, from, to, days: [{ busy, free }] × 7（0=日…6=土）, u, del? } }  … 期間ごとの型
//   dayplans:   { 'YYYY-MM-DD': { choice: 'busy'|'free'|null, hours: 文字列|null, todo: 文字列|null, u } }  … 1日ごとの選択と上書き
//   themes:     { '<id>': { id, subject, title, kind: 'full'|'frame', stage: 0〜3, order, u, del? } }  … 専門記述のテーマ
//               stage：0=未着手 1=骨組み 2=書けた 3=覚えた（kind=frame は 1 まで）
//   tasks:      { '<id>': { id, week: 週の月曜（試験後は試験後の開始日）, side: 'tocho'|'minkan', text, order, done, u, del? } }  … 週ごとにやること
//   goals:      { 'YYYY-MM:tocho|minkan': { text, u } }  … 月ごとの目標
//   decisions:  { '<id>': { id, title, note, due: 'YYYY-MM-DD'|null, memo, done, u, del? } }  … 決めること
//   events には民間の予定として companyId（会社）と notifyDays（何日前に通知。null=なし）も入る
// version … 端末に保存しているデータの形のバージョン（古い形は load() で変換する）
//   daily の skip: ['tac'] … その日だけ一覧から消した毎日のチェック
//   settings:   端末だけの設定（同期しない）
//   pending:    { '<coll>\t<key>': true } … まだ送っていない変更

import { uid } from './util.js';

const KEY = 'shukatsu-dash:v1';
export const SYNC_COLLS = ['daily', 'hours', 'weekChecks', 'companies', 'events', 'prefs', 'profile', 'routine', 'periods', 'dayplans', 'themes', 'tasks', 'goals', 'decisions'];
export const DATA_VERSION = 3;
const listeners = new Set();

function empty() {
  const st = { version: DATA_VERSION, pending: {}, settings: {}, seeded: true };
  for (const c of SYNC_COLLS) st[c] = {};
  return st;
}

/** 古い形のデータを今の形にする（読み込むたびに呼ぶ。何度呼んでも同じ結果） */
function migrate(st) {
  const v = Number(st.version) || 1;
  if (v < 2) {
    // v2：計画を 11/30 開始に差し替え。11/23 の週と、都庁の週チェック（中身が変わった）は捨てる
    for (const k of Object.keys(st.weekChecks || {})) {
      if (k < '2026-11-30' || k.includes(':tocho:')) delete st.weekChecks[k];
    }
    for (const k of Object.keys(st.pending || {})) {
      const [c, key] = k.split('\t');
      if (c === 'weekChecks' && (key < '2026-11-30' || key.includes(':tocho:'))) delete st.pending[k];
    }
    // 会社の A・B・C は使わない（データには残っていても無視する）
  }
  st.version = DATA_VERSION;
  return st;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      // バージョンは保存されていた値で判断する（無ければ最初の形 = 1）
      return migrate({ ...empty(), ...saved, version: Number(saved.version) || 1 });
    }
  } catch (e) {
    console.warn('保存データを読めませんでした', e);
  }
  return empty();
}

let state = load();

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('保存できませんでした', e);
  }
  listeners.forEach((fn) => fn());
}

/** レコードを書き込み、未送信として印を付ける */
function put(coll, key, rec) {
  state[coll][key] = { ...rec, u: Math.max(Date.now(), (state[coll][key]?.u || 0) + 1) };
  state.pending[`${coll}\t${key}`] = true;
  save();
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---- 毎日のチェック ----
export function getDaily(day) {
  return state.daily[day] || {};
}
export function toggleDaily(day, key) {
  const cur = state.daily[day] || {};
  put('daily', day, { ...cur, [key]: !cur[key] });
}

/** その日だけ一覧から消す／戻す */
export function setDailySkip(day, key, skip) {
  const cur = state.daily[day] || {};
  const list = new Set(cur.skip || []);
  if (skip) list.add(key); else list.delete(key);
  put('daily', day, { ...cur, skip: [...list] });
}
/** ずっと消している毎日のチェック */
export function hiddenChecks() {
  return state.prefs?.dailyChecks?.hidden || [];
}
export function setCheckHidden(key, hidden) {
  const list = new Set(hiddenChecks());
  if (hidden) list.add(key); else list.delete(key);
  put('prefs', 'dailyChecks', { hidden: [...list] });
}
/** その日にホームに出す毎日のチェック */
export function visibleChecks(checks, day) {
  const hidden = new Set(hiddenChecks());
  const skip = new Set(getDaily(day).skip || []);
  return checks.filter((c) => !hidden.has(c.id) && !skip.has(c.id));
}

// ---- 勉強時間 ----
export function getHours(day) {
  return state.hours[day] || { h: 0, tags: [] };
}
export function setHours(day, h, tags) {
  put('hours', day, { h: Math.max(0, Math.round(h * 2) / 2), tags: tags || [] });
}
export function sumHours(days) {
  return days.reduce((s, d) => s + (state.hours[d]?.h || 0), 0);
}

// ---- 週チェック ----
export function isWeekChecked(id) {
  return !!state.weekChecks[id]?.v;
}
export function toggleWeek(id) {
  put('weekChecks', id, { v: !isWeekChecked(id) });
}

// ---- 会社 ----
export function listCompanies() {
  return Object.values(state.companies).filter((c) => !c.del);
}
export function getCompany(id) {
  const c = state.companies[id];
  return c && !c.del ? c : null;
}
export function upsertCompany(c) {
  const id = c.id || uid();
  put('companies', id, { ...state.companies[id], ...c, id });
  return id;
}
export function deleteCompany(id) {
  if (!state.companies[id]) return;
  put('companies', id, { id, del: true });
}

// ---- 予定 ----
/** from〜to（YYYY-MM-DD、両端を含む）の予定を、日付・時刻の順に */
export function listEvents(from, to) {
  return Object.values(state.events || {})
    .filter((e) => !e.del && e.date >= from && e.date <= to)
    .sort((a, b) => (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')));
}
export function getEvent(id) {
  const e = state.events?.[id];
  return e && !e.del ? e : null;
}
export function upsertEvent(e) {
  const id = e.id || uid();
  put('events', id, { ...state.events[id], ...e, id });
  return id;
}
export function deleteEvent(id) {
  if (!state.events?.[id]) return;
  put('events', id, { id, del: true });
}

// ---- 方針（同期データ） ----
export function getProfile() {
  const p = state.profile?.policy;
  return p && !p.del ? p : null;
}

// ---- 日曜ルーティン ----
export function isRoutineChecked(sunday, i) {
  return !!state.routine?.[`${sunday}:${i}`]?.v;
}
export function toggleRoutine(sunday, i) {
  put('routine', `${sunday}:${i}`, { v: !isRoutineChecked(sunday, i) });
}

// ---- 期間ごとの型 ----
export function listPeriods() {
  return Object.values(state.periods || {}).filter((p) => !p.del && p.from && p.to && Array.isArray(p.days)).sort((a, b) => a.from.localeCompare(b.from));
}
export function getPeriod(id) {
  const p = state.periods?.[id];
  return p && !p.del ? p : null;
}
/** その日に当てはまる期間（重なっていれば、あとから始まる方） */
export function periodFor(day) {
  return listPeriods().filter((p) => p.from <= day && day <= p.to).sort((a, b) => b.from.localeCompare(a.from))[0] || null;
}
export function upsertPeriod(p) {
  const id = p.id || `p-${uid()}`;
  put('periods', id, { ...state.periods[id], ...p, id });
  return id;
}
export function deletePeriod(id) {
  if (!state.periods?.[id]) return;
  put('periods', id, { id, del: true });
}

// ---- 1日ごとの選択と上書き ----
export function getDayPlan(day) {
  return state.dayplans?.[day] || {};
}
export function setDayPlan(day, patch) {
  put('dayplans', day, { ...getDayPlan(day), ...patch });
}

// ---- 専門記述のテーマ ----
export function listThemes(subject) {
  return Object.values(state.themes || {})
    .filter((t) => !t.del && t.subject && (!subject || t.subject === subject))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.title).localeCompare(String(b.title), 'ja'));
}
export function getTheme(id) {
  const t = state.themes?.[id];
  return t && !t.del ? t : null;
}
export function upsertTheme(t) {
  const id = t.id || `th-${uid()}`;
  const cur = state.themes?.[id];
  const subject = t.subject || cur?.subject;
  const last = Math.max(0, ...listThemes(subject).filter((x) => x.id !== id).map((x) => x.order ?? 0)) + 1;
  // 新しいテーマと、科目を移したテーマは、その科目の最後に並べる
  const moved = cur && subject !== cur.subject;
  const order = !cur || moved ? last : (cur.order ?? last);
  const next = { ...cur, ...t, id, subject, order };
  if (next.kind === 'frame' && next.stage > 1) next.stage = 1; // 骨組みだけのテーマは「骨組み」まで
  put('themes', id, next);
  return id;
}
export function setThemeStage(id, stage) {
  const t = getTheme(id);
  if (t) upsertTheme({ ...t, stage: Math.max(0, Math.min(t.kind === 'frame' ? 1 : 3, stage)) });
}
/** 同じ科目の中で1つ上（dir=-1）／下（dir=1）と入れ替える */
export function moveTheme(id, dir) {
  const t = getTheme(id);
  if (!t) return;
  const list = listThemes(t.subject);
  const i = list.findIndex((x) => x.id === id);
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  // 並び順を 1, 2, 3 … に振り直してから入れ替える（同じ order が混ざっていても崩れない）
  list.forEach((x, k) => { if ((x.order ?? 0) !== k + 1) put('themes', x.id, { ...x, order: k + 1 }); });
  const a = state.themes[list[i].id], b = state.themes[list[j].id];
  put('themes', a.id, { ...a, order: j + 1 });
  put('themes', b.id, { ...b, order: i + 1 });
}
export function deleteTheme(id) {
  if (!state.themes?.[id]) return;
  put('themes', id, { id, del: true });
}

// ---- 週ごとにやること（都庁・民間） ----
export function hasTasks() {
  return Object.values(state.tasks || {}).some((t) => !t.del);
}
export function listTasks(week, side) {
  return Object.values(state.tasks || {})
    .filter((t) => !t.del && t.week === week && (!side || t.side === side))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}
export function getTask(id) {
  const t = state.tasks?.[id];
  return t && !t.del ? t : null;
}
export function upsertTask(t) {
  const id = t.id || `t-${uid()}`;
  const cur = state.tasks?.[id];
  const week = t.week || cur?.week;
  const side = t.side || cur?.side;
  const moved = cur && (week !== cur.week || side !== cur.side);
  const last = Math.max(0, ...listTasks(week, side).filter((x) => x.id !== id).map((x) => x.order ?? 0)) + 1;
  put('tasks', id, { ...cur, ...t, id, week, side, order: !cur || moved ? last : (cur.order ?? last) });
  return id;
}
export function toggleTask(id) {
  const t = getTask(id);
  if (t) put('tasks', id, { ...t, done: !t.done });
}
export function moveTask(id, dir) {
  const t = getTask(id);
  if (!t) return;
  const list = listTasks(t.week, t.side);
  const i = list.findIndex((x) => x.id === id), j = i + dir;
  if (j < 0 || j >= list.length) return;
  list.forEach((x, k) => { if ((x.order ?? 0) !== k + 1) put('tasks', x.id, { ...x, order: k + 1 }); });
  const a = state.tasks[list[i].id], b = state.tasks[list[j].id];
  put('tasks', a.id, { ...a, order: j + 1 });
  put('tasks', b.id, { ...b, order: i + 1 });
}
export function deleteTask(id) {
  if (state.tasks?.[id]) put('tasks', id, { id, del: true });
}

// ---- 月ごとの目標 ----
export function getGoal(month, side) {
  return state.goals?.[`${month}:${side}`]?.text || '';
}
export function setGoal(month, side, text) {
  put('goals', `${month}:${side}`, { text: String(text || '') });
}

// ---- 決めること ----
/** 期限が近い順（期限なしは最後）。done=true は決定済み */
export function listDecisions() {
  return Object.values(state.decisions || {}).filter((d) => !d.del && d.title)
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || String(a.title).localeCompare(String(b.title), 'ja'));
}
export function getDecision(id) {
  const d = state.decisions?.[id];
  return d && !d.del ? d : null;
}
export function upsertDecision(d) {
  const id = d.id || `d-${uid()}`;
  put('decisions', id, { ...state.decisions?.[id], ...d, id });
  return id;
}
export function deleteDecision(id) {
  if (state.decisions?.[id]) put('decisions', id, { id, del: true });
}

// ---- 民間の予定（events の一部） ----
export function listCompanyEvents(companyId) {
  return Object.values(state.events || {}).filter((e) => !e.del && e.companyId === companyId)
    .sort((a, b) => (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')));
}
/** 民間の予定：会社にひもづくもの、または民間として入れたもの */
export function listMinkanEvents(from, to) {
  return Object.values(state.events || {})
    .filter((e) => !e.del && (e.companyId || e.kind === 'minkan') && (!from || e.date >= from) && (!to || e.date <= to))
    .sort((a, b) => (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')));
}

// ---- 端末だけの設定 ----
export function getSetting(k, dflt) {
  return k in state.settings ? state.settings[k] : dflt;
}
export function setSetting(k, v) {
  state.settings[k] = v;
  save();
}

// ---- 同期用 ----
export function pendingCount() {
  return Object.keys(state.pending).length;
}

/** 未送信の変更を取り出す（送信用の形） */
export function takePending() {
  return Object.keys(state.pending)
    .map((pk) => {
      const [c, k] = pk.split('\t');
      const rec = state[c]?.[k];
      if (!rec) return null;
      const { u, ...d } = rec;
      return { c, k, d, u };
    })
    .filter(Boolean);
}

/** 送信できた変更の印を外す（送信中に再度変更されたものは残す） */
export function clearPending(sent) {
  for (const { c, k, u } of sent) {
    if (state[c]?.[k]?.u === u) delete state.pending[`${c}\t${k}`];
  }
  save();
}

/** サーバーから来た変更を取り込む（新しい方が勝つ） */
export function applyRemote(changes) {
  let changed = false;
  for (const { c, k, d, u } of changes) {
    if (!SYNC_COLLS.includes(c)) continue;
    const local = state[c][k];
    if (!local || u > local.u) {
      state[c][k] = { ...d, u };
      delete state.pending[`${c}\t${k}`];
      changed = true;
    }
  }
  // M1 で入った初期の会社（ID がランダム）と、固定 ID の初期データが二重にならないようにする。
  // 一度も編集していない固定 ID の初期データ（u=1）で、同じ名前の会社がほかにあれば消す（送信しない）。
  const names = new Set(Object.values(state.companies).filter((c) => !c.del && !c.id?.startsWith('seed-')).map((c) => c.name));
  for (const [id, c] of Object.entries(state.companies)) {
    if (id.startsWith('seed-') && c.u === 1 && names.has(c.name)) {
      delete state.companies[id];
      changed = true;
    }
  }
  if (changed) save();
  return changed;
}

/** 端末にある全データを未送信扱いにする（初めて同期するとき） */
export function markAllPending() {
  for (const c of SYNC_COLLS) {
    for (const [k, rec] of Object.entries(state[c])) {
      if (rec.u === 1) continue; // 一度も編集していない初期データは送らない
      state.pending[`${c}\t${k}`] = true;
    }
  }
  save();
}

// ---- バックアップ ----
export function exportAll() {
  return JSON.stringify({ app: 'shukatsu-dash', exportedAt: new Date().toISOString(), data: state }, null, 2);
}
export function importAll(text) {
  const obj = JSON.parse(text);
  const data = obj && obj.data;
  if (!data || typeof data !== 'object' || !data.hours || !data.companies) throw new Error('形式が違います');
  state = { ...empty(), ...data, settings: state.settings };
  // 読み込んだ内容をほかの端末にも反映させる
  const now = Date.now();
  for (const c of SYNC_COLLS) {
    for (const k of Object.keys(state[c])) {
      state[c][k].u = Math.max(state[c][k].u || 0, now);
      state.pending[`${c}\t${k}`] = true;
    }
  }
  save();
}
export function resetAll() {
  // ほかの端末にも「消した」ことが伝わるよう、同期データは空の削除レコードで上書きする
  const now = Date.now();
  const next = { ...empty(), settings: state.settings, seeded: true };
  for (const c of SYNC_COLLS) {
    // 方針（profile）と期間の型（periods）は本人の設定なので、端末のリセットでは消さない
    if (c === 'profile' || c === 'periods') { next[c] = state[c]; continue; }
    for (const k of Object.keys(state[c])) {
      next[c][k] = ['companies', 'events', 'themes', 'tasks', 'decisions'].includes(c) ? { id: k, del: true, u: now } : c === 'prefs' ? { u: now } : c === 'hours' ? { h: 0, tags: [], u: now } : { u: now };
      next.pending[`${c}\t${k}`] = true;
    }
  }
  state = next;
  save();
}
