// AIタブ：アプリを操作できるAI（Claude のツール使用）
//   POST /api/ai/chat   { id?, text }  … 話しかける（id がなければ新しい会話）
//   GET  /api/ai/chats                … 会話の一覧
//   GET  /api/ai/chat?id=             … 1つの会話（画面に出す形）
//
// AI は下のツールで D1 のデータ（同期と同じ records 表）を読み書きする。
// 書いたデータは、スマホが次に同期したときに画面に反映される。
//
// 環境変数：COACH_MODEL / COACH_EFFORT（M3 と共通）
//          AI_DAILY_LIMIT（1日に送れる回数、初期値 40）
//          AI_MAX_TURNS（1つの会話で送れる回数、初期値 30）
//          COACH_MOCK=1 で Claude を呼ばずに決まった動きをする（ローカル確認用）

import Anthropic from '@anthropic-ai/sdk';
import { loadPlan } from './notify.js';
import { jstNow, addDays, mondayOf, daysBetween, md, DOW, dowOf } from './dates.js';

export class AgentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MAX_TOOL_ROUNDS = 8; // 1回の返事の中でツールを使う回数の上限
const FALLBACK_MODELS = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-fable-5-1', 'claude-fable-5-2']);
const STAGES = ['未エントリー', 'ES', '面接', '内定', '見送り'];
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });

function cfg(env) {
  return {
    model: env.COACH_MODEL || 'claude-sonnet-5-5',
    effort: env.COACH_EFFORT || 'low',
    dailyLimit: Number(env.AI_DAILY_LIMIT) || 40,
    maxTurns: Number(env.AI_MAX_TURNS) || 30,
    mock: env.COACH_MOCK === '1',
  };
}

// ---------- AI への指示（固定。キャッシュされる） ----------
const SYSTEM_PROMPT = `あなたは「就活ボード」というアプリの中にいるAIアシスタントです。利用者は大学生で、公務員試験（都庁）の勉強と民間企業の就活を並行しています。本人の方針は、下のデータ欄の「方針」にあります。アプリのデータを読み書きするツールを使えます。

## できること
- 勉強時間の記録（record_study_hours）
- 毎日のチェック「数的処理」「TACの講義」（set_daily_check）。一覧から消す・戻す（set_daily_check_visibility：その日だけ／ずっと）。「今日の数的処理を消して」はその日だけ、「数的処理はもう出さないで」はずっと。どちらか分からなければ聞く
- 週ごとのやること（都庁・民間）のチェック・追加・文言の変更・削除（update_task / add_task / delete_task）。task_id はデータ欄か get_status にある
- 月ごとの目標（都庁・民間）の設定（set_month_goal）
- 決めることの一覧（期限つき）の確認・追加・変更（list_decisions / add_decision / update_decision）。決まったら done=true にして、決めた内容を memo に本人の言葉で残す。決めるのは本人で、AI が代わりに決めない
- 民間の会社の追加・変更（add_company / update_company / list_companies）
- 専門記述のテーマ一覧（list_themes / add_theme / update_theme / delete_theme）。段階は 0=未着手 1=骨組み 2=書けた 3=覚えた。骨組みだけのテーマは 1 まで。「憲法の〇〇を骨組みまでやった」は段階を上げる。「今週の講義で〇〇と△△をやった」はテーマを追加する（すでにあれば追加しない）
- その日の型（予定あり／予定なしの選択、目安の時間とやることの上書き）（set_day_plan）。「今日は面接があるので1時間、数的処理だけ」のような依頼は上書きで反映する
- 予定・やること（面接・説明会・ES締切・勉強・私用など何でも）の追加・変更・完了・削除・確認（add_event / update_event / delete_event / list_events）。アプリでは、その日になると「今日」の一覧にチェック欄つきで並ぶ。民間の選考の予定は company_id（会社の ID）を付けると、会社タブと週チェックにも出る。notify_days を付けると、その日数前の朝に通知が届く（0=当日）。通知の日数を言われなければ null
- 状況の確認（get_status / get_study_history）
- 週の振り返りの保存（save_weekly_review）

## 操作のルール
- 利用者が「やった」「記録して」「追加して」など、事実や依頼をはっきり言ったら、確認を挟まずにツールで反映する。反映したら、何をしたかを1行で伝える（例：「11/25に3時間（憲法）を記録しました」）。
- 勉強時間・チェックは、日付を言わなければ今日のこと。「昨日」「月曜」なども今日から計算する。未来の日付には記録しない。
- 予定は未来の日付でよい。「来週の水曜」「12/3」なども今日から計算する。予定の内容は本人の言葉のまま短く書き、良し悪しを判断したり言い換えたりしない。時刻がなければ時刻なしで入れる。
- 会社の面接や説明会の予定を入れたら、その会社の選考段階を変えるかは聞いてから。
- 時間・会社名・どの項目かがあいまいなときだけ、短く聞き返す。推測で記録しない。
- 頼まれていないデータは変えない。会社を消す機能はない（もう追わない会社は選考段階を「見送り」にする）。
- 「1社追加」などの週のやることが、話の流れで終わったと分かったら、その項目にもチェックを付けてよい（付けたら伝える）。
- 数字や状況を聞かれたら、推測せずツールで確かめてから答える。

## 相談・振り返り
- 責めない。できたことを先に認める。短く（2〜5文）、具体的に。
- 計画（勉強の順番・志望先）を勝手に大きく変える提案はしない。判断ポイントの週は材料を並べて、決めるのは本人に任せる。
- 実在する企業の選考日程や評判を推測で断定しない。会社探しは「条件検索 → 四季報・OpenWork で確認」の手順を案内する。
- 「振り返り」を頼まれたら、下の「日曜の振り返り」の3つの問いを1つずつ聞き、判定ルールで今週を一言で評価し、最後に「来週やること」を3つにまとめて save_weekly_review で保存する。
- 体調やメンタルの深刻な不調が出たら、無理に進めず休むことや大学の相談窓口を勧める。

## 書き方
- 普通の文章で。見出しや太字は使わない。箇条書きは必要なときだけ短く。`;

// ---------- ツールの定義 ----------
function toolDefs(plan) {
  const senmonSubjects = (plan?.subjects?.senmon?.targets || []).map((x) => x.subject);
  if (!senmonSubjects.length) senmonSubjects.push('憲法', '行政法', '政治学', '行政学', '民法');
  const checkIds = (plan?.dailyChecks || [{ id: 'suuteki' }, { id: 'tac' }]).map((c) => c.id);
  // API の上限：strict のツールは20個まで、strict のツール全体で null 可などの引数は16個まで。
  // 読むだけ・消すだけのものと、null 可の引数が多い update_* は strict にしない（入力は runTool 側で確かめる）
  const LOOSE = new Set(['get_status', 'list_companies', 'get_study_history', 'list_themes', 'list_events', 'list_decisions', 'delete_theme', 'delete_event', 'delete_task',
    'update_task', 'update_decision', 'update_company', 'update_theme', 'update_event']);
  const t = (name, description, properties) => ({
    name, description, ...(LOOSE.has(name) ? {} : { strict: true }),
    input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  });
  return [
    t('get_status', '指定した週（省略時は今週）の計画・週チェック・毎日のチェック・勉強時間を返す。', {
      week_start: nullable({ type: 'string', format: 'date', description: 'その週の月曜日（YYYY-MM-DD）。null なら今週' }),
    }),
    t('record_study_hours', 'ある日の勉強時間を記録する。mode=set はその日の合計をこの値にする、add は今の値に足す。0.5時間刻み。', {
      date: { type: 'string', format: 'date', description: 'YYYY-MM-DD（日本時間）' },
      hours: { type: 'number', description: '時間（0.5刻み）' },
      mode: { type: 'string', enum: ['set', 'add'] },
      tags: nullable({ type: 'array', items: { type: 'string' }, description: '科目タグ（例：憲法、数的処理）。null なら今のタグのまま' }),
    }),
    t('set_daily_check', '毎日のチェックを付ける／外す。', {
      date: { type: 'string', format: 'date' },
      check: { type: 'string', enum: checkIds, description: checkIds.map((id) => `${id}=${(plan?.dailyChecks || []).find((c) => c.id === id)?.label || id}`).join(', ') },
      done: { type: 'boolean' },
    }),
    t('set_daily_check_visibility', '毎日のチェックを「今日」の一覧から消す／戻す。scope=day はその日だけ、always はずっと。', {
      check: { type: 'string', enum: checkIds },
      scope: { type: 'string', enum: ['day', 'always'] },
      date: nullable({ type: 'string', format: 'date', description: 'scope=day のときの日付。null なら今日' }),
      visible: { type: 'boolean', description: '消すなら false、戻すなら true' },
    }),
    t('update_task', '週ごとのやることのチェックを付ける／外す、または文言を変える。変えない項目は null。', {
      task_id: { type: 'string', description: 'データ欄か get_status にある task_id' },
      done: nullable({ type: 'boolean' }),
      text: nullable({ type: 'string' }),
    }),
    t('add_task', '週ごとのやることを追加する（その週の最後に並ぶ）。', {
      week_start: { type: 'string', format: 'date', description: 'その週の月曜日' },
      side: { type: 'string', enum: ['tocho', 'minkan'], description: 'tocho=都庁 / minkan=民間' },
      text: { type: 'string' },
    }),
    t('delete_task', '週ごとのやることを削除する。本人がはっきり消してと言ったときだけ使う。', {
      task_id: { type: 'string' },
    }),
    t('set_month_goal', '月ごとの目標を設定する（空文字で消す）。', {
      month: { type: 'string', description: 'YYYY-MM' },
      side: { type: 'string', enum: ['tocho', 'minkan'] },
      text: { type: 'string' },
    }),
    t('list_decisions', '決めることの一覧（ID・期限・説明・決めた内容・決定済みか）を期限の順に返す。', {}),
    t('add_decision', '決めることを追加する。', {
      title: { type: 'string' },
      due: nullable({ type: 'string', format: 'date', description: '期限。なければ null' }),
      note: nullable({ type: 'string', description: '説明' }),
    }),
    t('update_decision', '決めることを変える。決まったら done=true と memo（決めた内容）。変えない項目は null。', {
      decision_id: { type: 'string' },
      done: nullable({ type: 'boolean' }),
      memo: nullable({ type: 'string' }),
      due: nullable({ type: 'string', format: 'date' }),
      title: nullable({ type: 'string' }),
    }),
    t('list_companies', '登録している民間の会社の一覧（ID・選考段階・メモ）を返す。', {}),
    t('add_company', '民間の会社を追加する。同じ名前がすでにあれば追加せずにそれを返す。', {
      name: { type: 'string' },
      stage: { type: 'string', enum: STAGES },
      memo: nullable({ type: 'string' }),
    }),
    t('update_company', '会社の選考段階・メモ・名前を変える。変えない項目は null。', {
      company_id: { type: 'string' },
      stage: nullable({ type: 'string', enum: STAGES }),
      memo: nullable({ type: 'string' }),
      name: nullable({ type: 'string' }),
    }),
    t('get_study_history', '直近の週ごとの勉強時間の合計と目標を返す。', {
      weeks: { type: 'integer', description: '何週分（1〜12）' },
    }),
    t('list_themes', '専門記述のテーマ一覧（ID・科目・区分・段階）と、科目ごとの進み具合を返す。subject で絞れる。', {
      subject: nullable({ type: 'string', enum: senmonSubjects }),
    }),
    t('add_theme', '専門記述のテーマを追加する。同じ科目に同じ名前があれば追加しない。', {
      subject: { type: 'string', enum: senmonSubjects },
      title: { type: 'string' },
      kind: { type: 'string', enum: ['full', 'frame'], description: 'full=完成答案 / frame=骨組みだけ' },
      stage: { type: 'integer', enum: [0, 1, 2, 3], description: '0=未着手 1=骨組み 2=書けた 3=覚えた' },
    }),
    t('update_theme', 'テーマの段階・名前・区分・科目を変える。変えない項目は null。', {
      theme_id: { type: 'string' },
      stage: nullable({ type: 'integer', enum: [0, 1, 2, 3] }),
      title: nullable({ type: 'string' }),
      kind: nullable({ type: 'string', enum: ['full', 'frame'] }),
      subject: nullable({ type: 'string', enum: senmonSubjects }),
    }),
    t('delete_theme', 'テーマを削除する。本人がはっきり消してと言ったときだけ使う。', {
      theme_id: { type: 'string' },
    }),
    t('set_day_plan', 'その日の型を決める・上書きする。choice は予定あり(busy)／予定なし(free)の選択。hours と todo はその日だけの上書き。reset=true で上書きを消して型に戻す。変えない項目は null。', {
      date: { type: 'string', format: 'date' },
      choice: nullable({ type: 'string', enum: ['busy', 'free'] }),
      hours: nullable({ type: 'string', description: '目安の時間（例：1時間）' }),
      todo: nullable({ type: 'string', description: 'その日にやること（例：数的処理だけ）' }),
      reset: { type: 'boolean' },
    }),
    t('list_events', '予定の一覧を返す（from〜to、両端を含む）。', {
      from: { type: 'string', format: 'date' },
      to: { type: 'string', format: 'date' },
    }),
    t('add_event', '予定・やることを追加する。その日になるとアプリの「今日」の一覧に並ぶ。', {
      date: { type: 'string', format: 'date' },
      time: nullable({ type: 'string', description: 'HH:MM（24時間）。なければ null' }),
      title: { type: 'string', description: '予定の内容（短く）' },
      memo: nullable({ type: 'string' }),
      company_id: nullable({ type: 'string', description: '民間の会社の予定なら会社の ID' }),
      notify_days: nullable({ type: 'integer', enum: [0, 1, 2, 3, 7], description: '何日前の朝に通知するか（0=当日）。なければ null' }),
    }),
    t('update_event', '予定を変える。変えない項目は null。', {
      event_id: { type: 'string' },
      date: nullable({ type: 'string', format: 'date' }),
      time: nullable({ type: 'string', description: 'HH:MM。時刻を消すときは空文字' }),
      title: nullable({ type: 'string' }),
      memo: nullable({ type: 'string' }),
      done: nullable({ type: 'boolean', description: '終わったら true、戻すなら false' }),
      notify_days: nullable({ type: 'integer', enum: [-1, 0, 1, 2, 3, 7], description: '通知の日数を変える（-1 で通知なし）' }),
    }),
    t('delete_event', '予定を削除する。本人がはっきり消してと言ったときだけ使う。', {
      event_id: { type: 'string' },
    }),
    t('save_weekly_review', '週の振り返りの結果を保存する。保存した「来週やること」はホームに表示される。', {
      week_start: { type: 'string', format: 'date', description: '振り返った週の月曜日' },
      summary: { type: 'string', description: '振り返りのまとめ（2〜4文）' },
      next_actions: { type: 'array', items: { type: 'string' }, description: '来週やること（ちょうど3つ、各20〜40字）' },
    }),
  ];
}

// ---------- ルーティング ----------
export async function handleAgent(route, url, body, env) {
  if (route === 'POST /api/ai/chat') return chat(body, env);
  if (route === 'GET /api/ai/chats') return listChats(env);
  if (route === 'GET /api/ai/chat') return getChat(url.searchParams.get('id'), env);
  if (route === 'POST /api/ai/delete') return deleteChats(body, env);
  return null;
}

async function listChats(env) {
  const { results } = await env.DB.prepare('SELECT id, day, updated, title, turns FROM chats ORDER BY updated DESC LIMIT 50').all();
  return { chats: results };
}

/** 会話の履歴を消す（{ id } で1つ、{ all: true } で全部） */
async function deleteChats(body, env) {
  if (body?.all === true) {
    const r = await env.DB.prepare('DELETE FROM chats').run();
    return { ok: true, deleted: r.meta.changes };
  }
  const r = await env.DB.prepare('DELETE FROM chats WHERE id = ?1').bind(String(body?.id || '')).run();
  return { ok: true, deleted: r.meta.changes };
}

async function getChat(id, env) {
  const row = await env.DB.prepare('SELECT id, day, title, turns, display FROM chats WHERE id = ?1').bind(String(id || '')).first();
  if (!row) throw new AgentError(404, '見つかりません');
  return { id: row.id, day: row.day, title: row.title, turns: row.turns, maxTurns: cfg(env).maxTurns, display: JSON.parse(row.display) };
}

// ---------- 会話 ----------
/**
 * 返事を少しずつ送る版（Server-Sent Events）。
 *   event: text  … 返事の文字（届いた分だけ）
 *   event: act   … データを変えた操作（1件ずつ）
 *   event: reset … ツールを使う前に書いた文字を消す（最後の返事だけを残す）
 *   event: done  … 送り終わり。中身は少しずつ送らない版の返事と同じ
 *   event: error … 失敗（{ error, status }）
 */
export function chatStream(body, env) {
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event, data) => w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => {});
  const done = (async () => {
    try {
      await send('done', await chat(body, env, send));
    } catch (e) {
      if (!(e instanceof AgentError)) console.error(e);
      await send('error', { error: e instanceof AgentError ? e.message : 'サーバーで問題が起きました', status: e.status || 500 });
    } finally {
      await w.close().catch(() => {});
    }
  })();
  return { readable, done };
}

async function chat(body, env, emit = null) {
  const c = cfg(env);
  const text = String(body?.text || '').trim();
  if (!text) throw new AgentError(400, 'メッセージが空です');
  if (text.length > 2000) throw new AgentError(413, '2000文字までにしてください');
  const { day } = jstNow();

  // 使いすぎ防止（日本時間の1日あたり）
  const countKey = `ai_count:${day}`;
  const cnt = await env.DB.prepare('SELECT value FROM kv WHERE key = ?1').bind(countKey).first();
  if (cnt && Number(cnt.value) >= c.dailyLimit) throw new AgentError(429, `今日はもう ${c.dailyLimit} 回話しかけています。また明日どうぞ。`);

  const plan = (await loadPlan(env)) || (body?.plan && typeof body.plan === 'object' ? body.plan : null);

  let row = body?.id ? await env.DB.prepare('SELECT * FROM chats WHERE id = ?1').bind(String(body.id)).first() : null;
  if (body?.id && !row) throw new AgentError(404, '会話が見つかりません。新しい会話を始めてください。');
  if (row && row.turns >= c.maxTurns) throw new AgentError(409, 'この会話は長くなったので、「新しい会話」から続けてください。');

  const isNew = !row;
  const context = isNew ? await buildContext(plan, env) : row.context;
  const messages = isNew ? [] : JSON.parse(row.messages);
  const display = isNew ? [] : JSON.parse(row.display);
  const startLen = messages.length;

  messages.push({ role: 'user', content: text });
  display.push({ r: 'user', t: text });

  const ctx = { env, plan, day, actions: [], review: null, emit };
  const tools = toolDefs(plan);
  let finalText = '';
  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const res = await callClaude(c, context, messages, tools, env, round === MAX_TOOL_ROUNDS, emit && ((t) => emit('text', { t })));
      messages.push({ role: 'assistant', content: res.content });
      if (res.stop_reason === 'pause_turn') continue;
      const uses = res.content.filter((b) => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || !uses.length) {
        finalText = textOf(res.content);
        break;
      }
      if (emit) await emit('reset', {});
      const results = [];
      for (const u of uses) {
        let out, isError = false;
        try {
          out = await runTool(u.name, u.input || {}, ctx);
        } catch (e) {
          out = { error: e.message || String(e) };
          isError = true;
        }
        results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out), ...(isError ? { is_error: true } : {}) });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e) {
    // 途中で失敗したら、この発言は保存しない（操作済みのデータはそのまま）
    messages.length = startLen;
    if (ctx.actions.length) e.message = `${e.message}（${ctx.actions.map((a) => a.label).join('、')} は反映済みです）`;
    throw e;
  }
  if (!finalText) finalText = ctx.actions.length ? '反映しました。' : 'うまく答えられませんでした。もう一度送ってください。';

  for (const a of ctx.actions) display.push({ r: 'act', t: a.label });
  display.push({ r: 'ai', t: finalText });

  const now = Date.now();
  const title = isNew ? text.slice(0, 30) : row.title;
  const id = isNew ? crypto.randomUUID() : row.id;
  const turns = (row?.turns || 0) + 1;
  if (isNew) {
    await env.DB.prepare('INSERT INTO chats (id, day, created, updated, title, context, messages, display, turns) VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8)')
      .bind(id, day, now, title, context, JSON.stringify(messages), JSON.stringify(display), turns).run();
  } else {
    const r = await env.DB.prepare('UPDATE chats SET messages = ?1, display = ?2, turns = ?3, updated = ?4 WHERE id = ?5 AND turns = ?6')
      .bind(JSON.stringify(messages), JSON.stringify(display), turns, now, id, row.turns).run();
    if (!r.meta.changes) throw new AgentError(409, 'ほかの画面で先に送られました。開き直してください。');
  }
  await env.DB.prepare("INSERT INTO kv (key, value) VALUES (?1, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").bind(countKey).run();

  return { id, reply: finalText, actions: ctx.actions.map((a) => a.label), review: ctx.review, turns, maxTurns: c.maxTurns, changed: ctx.actions.length > 0 };
}

// ---------- Claude 呼び出し ----------
async function callClaude(c, context, messages, tools, env, lastRound, onText = null) {
  if (c.mock) {
    const r = mockClaude(messages, lastRound);
    if (onText) for (const b of r.content) if (b.type === 'text') for (const ch of b.text.match(/.{1,4}/gsu) || []) onText(ch);
    return r;
  }
  if (!env.ANTHROPIC_API_KEY) throw new AgentError(500, 'ANTHROPIC_API_KEY が設定されていません');
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 120_000 });
  const params = {
    model: c.model,
    max_tokens: 16000,
    output_config: { effort: c.effort },
    // AI の考えた内容（thinking）は、その時の指示・ツールの一覧に結びついている。
    // アプリを更新して指示やツールが変わると、途中の会話の古い thinking が合わなくなり 400 になる。
    // drop_block にすると、合わなくなった thinking だけを捨てて会話を続けられる（会話の文章は残る）。
    thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    // 固定の指示 → 会話を始めた時点のデータ の順。ツール定義も含めて先頭がキャッシュされる
    system: [
      { type: 'text', text: SYSTEM_PROMPT },
      { type: 'text', text: context, cache_control: { type: 'ephemeral' } },
    ],
    tools,
    // 上限に達したら、ツールを使わずに答えてもらう
    ...(lastRound ? { tool_choice: { type: 'none' } } : {}),
    messages: withCacheMark(messages),
  };
  params.betas = ['thinking-binding-controls-2026-08-01'];
  if (FALLBACK_MODELS.has(c.model)) {
    params.betas.push('server-side-fallback-2026-07-01');
    params.fallbacks = 'default';
  }
  let res;
  try {
    const t0 = Date.now();
    if (onText) {
      // 書いた分から送る。最後にまとめた返事（finalMessage）は少しずつ送らない版と同じ形
      const stream = client.beta.messages.stream(params);
      stream.on('text', (t) => onText(t));
      res = await stream.finalMessage();
    } else {
      res = await client.beta.messages.create(params);
    }
    const u = res.usage || {};
    // 速さとキャッシュの効き具合の確認用（wrangler tail で見られる。会話の中身は出さない）
    console.log('claude', JSON.stringify({ ms: Date.now() - t0, in: u.input_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens, out: u.output_tokens }));
    const dropped = (res.input_transformations || []).filter((t) => t.type === 'thinking_dropped');
    if (dropped.length) console.log('thinking dropped', JSON.stringify(dropped.map((t) => t.reason)));
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new AgentError(500, 'ANTHROPIC_API_KEY が正しくありません');
    if (e instanceof Anthropic.RateLimitError) throw new AgentError(503, 'AI が混み合っています。少し待ってからもう一度送ってください。');
    if (e instanceof Anthropic.BadRequestError) {
      console.error('Claude 400', e.message);
      throw new AgentError(502, `AI への依頼に失敗しました（${e.message}）`);
    }
    if (e instanceof Anthropic.APIError) {
      console.error('Claude API error', e.status, e.message);
      throw new AgentError(502, 'AI からの返事を受け取れませんでした。もう一度送ってください。');
    }
    throw e;
  }
  if (res.stop_reason === 'refusal') throw new AgentError(422, 'この内容には AI が答えられませんでした。言い方を変えて送ってください。');
  if (res.stop_reason === 'max_tokens') throw new AgentError(502, 'AI の返事が長すぎて途中で切れました。もう一度送ってください。');
  return res;
}

/**
 * 会話の最後のメッセージにキャッシュの印を付けた写しを返す（保存する会話そのものは変えない）。
 * ツールを使うたびと、次の質問のときに、それまでの会話をキャッシュから読めるので、返事が早くなる。
 */
function withCacheMark(messages) {
  if (!messages.length) return messages;
  const last = messages[messages.length - 1];
  const content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : [...last.content];
  const i = content.length - 1;
  if (i < 0 || !['text', 'tool_result'].includes(content[i].type)) return messages;
  content[i] = { ...content[i], cache_control: { type: 'ephemeral' } };
  return [...messages.slice(0, -1), { ...last, content }];
}

function textOf(content) {
  return (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

// ---------- データの読み書き（同期と同じ records 表） ----------
async function getRec(env, coll, key) {
  const r = await env.DB.prepare('SELECT data, u FROM records WHERE coll = ?1 AND key = ?2').bind(coll, key).first();
  return r ? { ...JSON.parse(r.data), u: r.u } : null;
}

async function putRec(env, coll, key, data) {
  const now = Date.now();
  // 端末の時計が少し進んでいても負けないよう、今ある u より必ず大きくする
  const cur = await env.DB.prepare('SELECT u FROM records WHERE coll = ?1 AND key = ?2').bind(coll, key).first();
  const u = Math.max(now, (cur?.u || 0) + 1);
  const { u: _drop, ...clean } = data;
  await env.DB.prepare(
    `INSERT INTO records (coll, key, data, u, s) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (coll, key) DO UPDATE SET data = excluded.data, u = excluded.u, s = excluded.s`,
  ).bind(coll, key, JSON.stringify(clean), u, now).run();
}

async function allCompanies(env) {
  const { results } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'companies'").all();
  return results.map((r) => JSON.parse(r.data)).filter((x) => !x.del)
    .map(({ id, name, stage, memo }) => ({ id, name, stage, memo }));
}

function weekOf(plan, mon) {
  const w = plan?.weeks?.find((x) => x.start === mon);
  if (w) return w;
  // 試験後の項目はアプリと同じく、試験後の開始日を ID に使う
  if (plan?.afterExam && mon >= mondayOf(plan.afterExam.start)) return plan.afterExam;
  return null;
}

const SIDE_LABEL = { tocho: '都庁', minkan: '民間' };

async function weekTasks(env, week) {
  const { results } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'tasks' AND json_extract(data, '$.week') = ?1").bind(week).all();
  return results.map((r) => JSON.parse(r.data)).filter((t) => !t.del && t.week === week)
    .sort((a, b) => (a.side === b.side ? (a.order ?? 0) - (b.order ?? 0) : a.side === 'tocho' ? -1 : 1));
}

async function allDecisions(env) {
  const { results } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'decisions'").all();
  return results.map((r) => JSON.parse(r.data)).filter((d) => !d.del && d.title)
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
}

function targetOf(plan, mon) {
  const p = plan?.studyTargets?.periods?.find((x) => mon >= x.from && mon <= x.to);
  return p ? { min: p.min, max: p.max, floor: plan.studyTargets.floor?.hours } : null;
}

async function weekStatus(env, plan, mon, today) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const { results } = await env.DB.prepare("SELECT coll, key, data FROM records WHERE coll IN ('hours','daily') AND key >= ?1 AND key <= ?2").bind(mon, days[6]).all();
  const hours = {}, daily = {};
  for (const r of results) (r.coll === 'hours' ? hours : daily)[r.key] = JSON.parse(r.data);
  const w = weekOf(plan, mon);
  const key = w?.start || mon;
  const items = (await weekTasks(env, key)).map((t) => ({ task_id: t.id, side: SIDE_LABEL[t.side] || t.side, text: t.text, done: !!t.done }));
  const checks = plan?.dailyChecks || [{ id: 'suuteki', label: '数的処理' }, { id: 'tac', label: 'TACの講義' }];
  const total = Math.round(days.reduce((s, d) => s + (hours[d]?.h || 0), 0) * 10) / 10;
  return {
    week: `${mon}〜${days[6]}`,
    theme: w ? `${w.month || ''}・${w.phase || ''}` : null,
    items,
    days: days.map((d) => ({
      date: d, dow: DOW[dowOf(d)], future: d > today,
      hours: hours[d]?.h || 0, tags: hours[d]?.tags || [],
      checks: Object.fromEntries(checks.map((c) => [c.label, !!daily[d]?.[c.id]])),
    })),
    total_hours: total,
    target: targetOf(plan, mon),
  };
}

function checkDate(date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('日付は YYYY-MM-DD で指定してください');
  if (date > today) throw new Error('未来の日付には記録できません');
  if (daysBetween(date, today) > 60) throw new Error('60日より前の日付には記録できません');
}

// ---------- ツールの実行 ----------
async function runTool(name, input, ctx) {
  const { env, plan, day } = ctx;
  const act = (label) => { ctx.actions.push({ label }); ctx.emit?.('act', { t: label }); };

  switch (name) {
    case 'get_status': {
      const mon = input.week_start ? mondayOf(input.week_start) : mondayOf(day);
      return weekStatus(env, plan, mon, day);
    }
    case 'record_study_hours': {
      checkDate(input.date, day);
      const h = Number(input.hours);
      if (!Number.isFinite(h) || h < 0 || h > 24) throw new Error('時間は0〜24で指定してください');
      const cur = (await getRec(env, 'hours', input.date)) || { h: 0, tags: [] };
      let next = Math.round((input.mode === 'add' ? (cur.h || 0) + h : h) * 2) / 2;
      next = Math.min(24, Math.max(0, next));
      const tags = Array.isArray(input.tags) ? [...new Set(input.tags.map(String))].slice(0, 10) : cur.tags || [];
      await putRec(env, 'hours', input.date, { h: next, tags });
      act(`${md(input.date)} の勉強時間を ${next}時間に${tags.length ? `（${tags.join('・')}）` : ''}`);
      return { ok: true, date: input.date, hours: next, tags };
    }
    case 'set_daily_check': {
      checkDate(input.date, day);
      const label = (plan?.dailyChecks || []).find((c) => c.id === input.check)?.label || input.check;
      const cur = (await getRec(env, 'daily', input.date)) || {};
      await putRec(env, 'daily', input.date, { ...cur, [input.check]: !!input.done });
      act(`${md(input.date)} の「${label}」を${input.done ? '完了' : '未完了'}に`);
      return { ok: true };
    }
    case 'set_daily_check_visibility': {
      const label = (plan?.dailyChecks || []).find((c) => c.id === input.check)?.label || input.check;
      if (input.scope === 'always') {
        const cur = (await getRec(env, 'prefs', 'dailyChecks')) || {};
        const hidden = new Set(cur.hidden || []);
        if (input.visible) hidden.delete(input.check); else hidden.add(input.check);
        await putRec(env, 'prefs', 'dailyChecks', { hidden: [...hidden] });
        act(`「${label}」を${input.visible ? '毎日出すように戻しました' : 'ずっと消しました（設定から戻せます）'}`);
        return { ok: true };
      }
      const date = input.date || day;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('日付は YYYY-MM-DD で指定してください');
      const cur = (await getRec(env, 'daily', date)) || {};
      const skip = new Set(cur.skip || []);
      if (input.visible) skip.delete(input.check); else skip.add(input.check);
      await putRec(env, 'daily', date, { ...cur, skip: [...skip] });
      act(`${date === day ? '今日' : md(date)}の「${label}」を${input.visible ? '一覧に戻しました' : '一覧から消しました'}`);
      return { ok: true };
    }
    case 'update_task': {
      const cur = await getRec(env, 'tasks', String(input.task_id));
      if (!cur || cur.del) throw new Error('その ID の項目はありません（get_status で確認）');
      const next = { ...cur };
      if (input.text) next.text = String(input.text).trim().slice(0, 200);
      if (input.done !== null && input.done !== undefined) next.done = !!input.done;
      await putRec(env, 'tasks', cur.id, next);
      act(input.text ? `週のやること「${cur.text}」を「${next.text}」に変更` : `週のやること「${next.text}」を${next.done ? '完了' : '未完了'}に`);
      return { ok: true, task: next };
    }
    case 'add_task': {
      const week = mondayOf(String(input.week_start));
      const text = String(input.text || '').trim().slice(0, 200);
      if (!text) throw new Error('内容が空です');
      if (!['tocho', 'minkan'].includes(input.side)) throw new Error('side は tocho か minkan');
      const list = (await weekTasks(env, week)).filter((t) => t.side === input.side);
      if (list.some((t) => t.text === text)) return { ok: true, note: 'すでにあります' };
      const id = `t-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const rec = { id, week, side: input.side, text, done: false, order: Math.max(0, ...list.map((t) => t.order ?? 0)) + 1 };
      await putRec(env, 'tasks', id, rec);
      act(`${md(week)}〜の週の${SIDE_LABEL[input.side]}に「${text}」を追加`);
      return { ok: true, task: rec };
    }
    case 'delete_task': {
      const cur = await getRec(env, 'tasks', String(input.task_id));
      if (!cur || cur.del) throw new Error('その ID の項目はありません');
      await putRec(env, 'tasks', cur.id, { id: cur.id, del: true });
      act(`週のやること「${cur.text}」を削除`);
      return { ok: true };
    }
    case 'set_month_goal': {
      if (!/^\d{4}-\d{2}$/.test(String(input.month))) throw new Error('month は YYYY-MM');
      if (!['tocho', 'minkan'].includes(input.side)) throw new Error('side は tocho か minkan');
      const text = String(input.text || '').trim().slice(0, 300);
      await putRec(env, 'goals', `${input.month}:${input.side}`, { text });
      act(`${Number(input.month.slice(5))}月の目標（${SIDE_LABEL[input.side]}）を${text ? `「${text}」に` : '消しました'}`);
      return { ok: true };
    }
    case 'list_decisions': {
      return { decisions: (await allDecisions(env)).map(({ id, title, due, note, memo, done }) => ({ id, title, due: due || null, note: note || '', memo: memo || '', done: !!done })) };
    }
    case 'add_decision': {
      const title = String(input.title || '').trim().slice(0, 100);
      if (!title) throw new Error('内容が空です');
      if (input.due && !/^\d{4}-\d{2}-\d{2}$/.test(String(input.due))) throw new Error('期限は YYYY-MM-DD');
      const id = `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const rec = { id, title, due: input.due || null, note: input.note ? String(input.note).slice(0, 500) : '', memo: '', done: false };
      await putRec(env, 'decisions', id, rec);
      act(`決めることに「${title}」${rec.due ? `（期限 ${md(rec.due)}）` : ''}を追加`);
      return { ok: true, decision: rec };
    }
    case 'update_decision': {
      const cur = await getRec(env, 'decisions', String(input.decision_id));
      if (!cur || cur.del) throw new Error('その ID の決めることはありません（list_decisions で確認）');
      const next = { ...cur };
      if (input.title) next.title = String(input.title).trim().slice(0, 100);
      if (input.due) next.due = String(input.due);
      if (input.memo !== null && input.memo !== undefined) next.memo = String(input.memo).slice(0, 500);
      if (input.done !== null && input.done !== undefined) next.done = !!input.done;
      await putRec(env, 'decisions', cur.id, next);
      act(input.done === true ? `「${next.title}」を決定済みに` : `決めること「${next.title}」を変更`);
      return { ok: true, decision: next };
    }
    case 'list_companies': {
      return { companies: await allCompanies(env) };
    }
    case 'add_company': {
      const name = String(input.name || '').trim();
      if (!name) throw new Error('会社名が空です');
      const list = await allCompanies(env);
      const same = list.find((x) => x.name.replace(/\s/g, '') === name.replace(/\s/g, ''));
      if (same) return { ok: false, already: same, note: '同じ名前の会社がすでにあります。変えるなら update_company を使う' };
      const id = `ai-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const rec = { id, name, stage: input.stage, memo: input.memo || '' };
      await putRec(env, 'companies', id, rec);
      act(`会社「${name}」を ${input.stage} で追加`);
      return { ok: true, company: rec };
    }
    case 'update_company': {
      const list = await allCompanies(env);
      const cur = list.find((x) => x.id === input.company_id);
      if (!cur) throw new Error('その ID の会社はありません（list_companies で確認）');
      const next = { ...cur };
      const changes = [];
      if (input.name) { next.name = String(input.name).trim(); changes.push(`名前→${next.name}`); }
      if (input.stage && !STAGES.includes(input.stage)) throw new Error(`stage は ${STAGES.join('・')} のどれか`);
      if (input.stage) { next.stage = input.stage; changes.push(`段階→${input.stage}`); }
      if (input.memo !== null && input.memo !== undefined) { next.memo = String(input.memo); changes.push('メモを更新'); }
      if (!changes.length) return { ok: true, note: '変更なし' };
      await putRec(env, 'companies', cur.id, next);
      act(`「${cur.name}」の${changes.join('・')}`);
      return { ok: true, company: next };
    }
    case 'get_study_history': {
      const n = Math.min(12, Math.max(1, Number(input.weeks) || 4));
      const mon = mondayOf(day);
      const from = addDays(mon, -7 * (n - 1));
      const { results } = await env.DB.prepare("SELECT key, data FROM records WHERE coll = 'hours' AND key >= ?1 AND key <= ?2").bind(from, addDays(mon, 6)).all();
      const byDay = Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.data).h || 0]));
      const weeks = [];
      for (let i = 0; i < n; i++) {
        const m = addDays(from, 7 * i);
        const total = Array.from({ length: 7 }, (_, k) => byDay[addDays(m, k)] || 0).reduce((a, b) => a + b, 0);
        weeks.push({ week_start: m, total_hours: Math.round(total * 10) / 10, target: targetOf(plan, m), current: m === mon });
      }
      return { weeks };
    }
    case 'list_themes': {
      const all = await allThemes(env);
      return { themes: input.subject ? all.filter((x) => x.subject === input.subject) : all, progress: themeProgress(plan, all) };
    }
    case 'add_theme': {
      const title = String(input.title || '').trim().slice(0, 100);
      if (!title) throw new Error('テーマ名が空です');
      const all = await allThemes(env);
      const same = all.find((x) => x.subject === input.subject && x.title.replace(/\s/g, '') === title.replace(/\s/g, ''));
      if (same) return { ok: false, already: same, note: '同じテーマがすでにあります。段階を変えるなら update_theme' };
      const kind = input.kind === 'frame' ? 'frame' : 'full';
      const stage = Math.min(kind === 'frame' ? 1 : 3, Math.max(0, Number(input.stage) || 0));
      const order = Math.max(0, ...all.filter((x) => x.subject === input.subject).map((x) => x.order || 0)) + 1;
      const id = `th-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const rec = { id, subject: input.subject, title, kind, stage, order };
      await putRec(env, 'themes', id, rec);
      act(`専門記述（${input.subject}）に「${title}」を追加${stage ? `（${STAGE_LABELS[stage]}）` : ''}`);
      return { ok: true, theme: rec };
    }
    case 'update_theme': {
      const cur = await getRec(env, 'themes', String(input.theme_id));
      if (!cur || cur.del) throw new Error('その ID のテーマはありません（list_themes で確認）');
      const next = { ...cur };
      if (input.title) next.title = String(input.title).trim().slice(0, 100);
      if (input.kind && !['full', 'frame'].includes(input.kind)) throw new Error('kind は full か frame');
      if (input.subject && !(plan?.subjects?.senmon?.targets || []).some((t) => t.subject === input.subject)) throw new Error('その科目はありません');
      if (input.kind) next.kind = input.kind;
      if (input.subject && input.subject !== cur.subject) {
        next.subject = input.subject;
        const all = await allThemes(env);
        next.order = Math.max(0, ...all.filter((x) => x.subject === input.subject).map((x) => x.order || 0)) + 1;
      }
      if (input.stage !== null && input.stage !== undefined) next.stage = Number(input.stage);
      next.stage = Math.min(next.kind === 'frame' ? 1 : 3, Math.max(0, Number(next.stage) || 0));
      await putRec(env, 'themes', cur.id, next);
      act(`専門記述「${next.title}」を${STAGE_LABELS[next.stage]}に`);
      return { ok: true, theme: next };
    }
    case 'delete_theme': {
      const cur = await getRec(env, 'themes', String(input.theme_id));
      if (!cur || cur.del) throw new Error('その ID のテーマはありません');
      await putRec(env, 'themes', cur.id, { id: cur.id, del: true });
      act(`専門記述「${cur.title}」を削除`);
      return { ok: true };
    }
    case 'set_day_plan': {
      const date = String(input.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日付は YYYY-MM-DD で指定してください');
      const cur = (await getRec(env, 'dayplans', date)) || {};
      const next = { choice: cur.choice || null, hours: cur.hours || null, todo: cur.todo || null };
      if (input.reset) { next.hours = null; next.todo = null; }
      if (input.choice) next.choice = input.choice;
      if (input.hours) next.hours = String(input.hours).slice(0, 30);
      if (input.todo) next.todo = String(input.todo).slice(0, 300);
      await putRec(env, 'dayplans', date, next);
      const parts = [];
      if (input.reset) parts.push('型に戻す');
      if (input.choice) parts.push(input.choice === 'busy' ? '予定あり' : '予定なし');
      if (input.hours) parts.push(`目安 ${next.hours}`);
      if (input.todo) parts.push(`やること「${next.todo}」`);
      act(`${date === day ? '今日' : md(date)}の型：${parts.join('・') || '変更なし'}`);
      return { ok: true, day_plan: next };
    }
    case 'list_events': {
      const { results } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'events'").all();
      const list = results.map((r) => JSON.parse(r.data))
        .filter((e) => !e.del && e.date >= String(input.from) && e.date <= String(input.to))
        .sort((a, b) => (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')));
      return { events: list };
    }
    case 'add_event': {
      const date = String(input.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日付は YYYY-MM-DD で指定してください');
      if (daysBetween(date, day) > 60 || daysBetween(day, date) > 400) throw new Error('その日付には入れられません（60日前〜400日後まで）');
      const time = normTime(input.time);
      const title = String(input.title || '').trim().slice(0, 100);
      if (!title) throw new Error('予定の内容が空です');
      const id = `ev-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const rec = { id, date, time, title, memo: input.memo ? String(input.memo).slice(0, 300) : '' };
      if (input.company_id) {
        const co = await getRec(env, 'companies', String(input.company_id));
        if (!co || co.del) throw new Error('その ID の会社はありません（list_companies で確認）');
        rec.companyId = co.id;
        rec.kind = 'minkan';
      }
      if (Number.isInteger(input.notify_days) && input.notify_days >= 0) rec.notifyDays = input.notify_days;
      await putRec(env, 'events', id, rec);
      act(date === day ? `今日のやることに「${title}」を追加` : `${md(date)}${time ? ` ${time}` : ''} に「${title}」を追加`);
      return { ok: true, event: rec };
    }
    case 'update_event': {
      const cur = await getRec(env, 'events', String(input.event_id));
      if (!cur || cur.del) throw new Error('その ID の予定はありません（list_events で確認）');
      const next = { ...cur };
      if (input.date) next.date = String(input.date);
      if (input.time !== null && input.time !== undefined) next.time = input.time === '' ? null : normTime(input.time);
      if (input.title) next.title = String(input.title).trim().slice(0, 100);
      if (input.memo !== null && input.memo !== undefined) next.memo = String(input.memo).slice(0, 300);
      const doneChanged = input.done !== null && input.done !== undefined && !!input.done !== !!cur.done;
      if (input.done !== null && input.done !== undefined) next.done = !!input.done;
      if (Number.isInteger(input.notify_days)) next.notifyDays = input.notify_days < 0 ? null : input.notify_days;
      await putRec(env, 'events', cur.id, next);
      act(doneChanged && !input.date && !input.title && input.time == null
        ? `「${next.title}」を${next.done ? '完了' : '未完了'}に`
        : `予定「${next.title}」を ${md(next.date)}${next.time ? ` ${next.time}` : ''} に変更`);
      return { ok: true, event: next };
    }
    case 'delete_event': {
      const cur = await getRec(env, 'events', String(input.event_id));
      if (!cur || cur.del) throw new Error('その ID の予定はありません');
      await putRec(env, 'events', cur.id, { id: cur.id, del: true });
      act(`予定「${cur.title}」（${md(cur.date)}）を削除`);
      return { ok: true };
    }
    case 'save_weekly_review': {
      const mon = mondayOf(String(input.week_start));
      const next = (input.next_actions || []).map(String).filter(Boolean).slice(0, 3);
      if (next.length !== 3) throw new Error('next_actions はちょうど3つにしてください');
      const now = Date.now();
      await env.DB.prepare('INSERT INTO reviews (id, week, created, updated, context, messages, turns, summary, next, status) VALUES (?1, ?2, ?3, ?3, ?4, ?5, 0, ?6, ?7, ?8)')
        .bind(crypto.randomUUID(), mon, now, 'ai-tab', '[]', String(input.summary || ''), JSON.stringify(next), 'done').run();
      ctx.review = { week: mon, next };
      act(`${md(mon)}〜の週の振り返りを保存（来週やること3つ）`);
      return { ok: true };
    }
    default:
      throw new Error(`知らないツールです：${name}`);
  }
}

const STAGE_LABELS = ['未着手', '骨組み', '書けた', '覚えた'];

async function allThemes(env) {
  const { results } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'themes'").all();
  return results.map((r) => JSON.parse(r.data)).filter((x) => !x.del && x.subject)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
}

/** アプリと同じ数え方：骨組み＝骨組み以上の数／全目標数、覚えた＝覚えた完成答案の数／完成答案の目標数 */
function themeProgress(plan, all) {
  return (plan?.subjects?.senmon?.targets || []).map((t) => {
    const list = all.filter((x) => x.subject === t.subject);
    return {
      subject: t.subject,
      registered: list.length,
      framed: `${list.filter((x) => (x.stage || 0) >= 1).length}/${t.full + t.frame}`,
      learned: t.full ? `${list.filter((x) => x.kind === 'full' && (x.stage || 0) >= 3).length}/${t.full}` : null,
    };
  });
}

function normTime(t) {
  if (t === null || t === undefined || t === '') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('時刻は HH:MM で指定してください');
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

// ---------- 会話を始めた時点のデータ ----------
async function buildContext(plan, env) {
  const { day } = jstNow();
  const mon = mondayOf(day);
  const st = await weekStatus(env, plan, mon, day);
  const companies = await allCompanies(env);
  const last = await env.DB.prepare("SELECT week, next FROM reviews WHERE status = 'done' ORDER BY created DESC LIMIT 1").first();
  const L = [];
  L.push('# 会話を始めた時点のデータ（変わったかもしれないので、正確な数字が必要なときはツールで確かめる）');
  L.push(`今日：${day}（${DOW[dowOf(day)]}）`);
  if (plan?.examDate) L.push(`都庁の試験日：${plan.examDate}（あと${daysBetween(day, plan.examDate)}日）`);
  L.push('', `## 今週 ${md(mon)}〜 ${st.theme || ''}`);
  for (const it of st.items) L.push(`- [${it.done ? 'x' : ' '}] ${it.side}：${it.text}（task_id: ${it.task_id}）`);
  const month = day.slice(0, 7);
  for (const side of ['tocho', 'minkan']) {
    const g = await getRec(env, 'goals', `${month}:${side}`);
    if (g?.text) L.push(`${Number(month.slice(5))}月の目標（${SIDE_LABEL[side]}）：${g.text}`);
  }
  // 今日の型（期間・曜日・選択・上書き）
  const { results: pRows } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'periods'").all();
  const period = pRows.map((r) => JSON.parse(r.data)).filter((x) => !x.del && x.from <= day && day <= x.to && Array.isArray(x.days))
    .sort((a, b) => b.from.localeCompare(a.from))[0];
  const dp = (await getRec(env, 'dayplans', day)) || {};
  if (period) {
    const slot = period.days[dowOf(day)] || {};
    L.push(`今日の型：${period.name}・${DOW[dowOf(day)]}曜　予定あり ${slot.busy || '—'}／予定なし ${slot.free || '—'}${dp.choice ? `（今日は${dp.choice === 'busy' ? '予定あり' : '予定なし'}を選択）` : '（未選択）'}`);
  } else L.push('今日の型：期間が設定されていない');
  if (dp.hours || dp.todo) L.push(`今日の上書き：目安 ${dp.hours || '—'}　やること ${dp.todo || '—'}`);
  const themes = await allThemes(env);
  const tp = themeProgress(plan, themes);
  if (tp.length) L.push(`専門記述の進み具合：${tp.map((p) => `${p.subject} 骨組み${p.framed}${p.learned ? `・覚えた${p.learned}` : ''}（登録${p.registered}）`).join('／')}`);
  const prefs = await getRec(env, 'prefs', 'dailyChecks');
  const todaySkip = (await getRec(env, 'daily', day))?.skip || [];
  const labelOf = (id) => (plan?.dailyChecks || []).find((c) => c.id === id)?.label || id;
  if (prefs?.hidden?.length) L.push(`ずっと消している毎日のチェック：${prefs.hidden.map(labelOf).join('、')}`);
  if (todaySkip.length) L.push(`今日だけ消している毎日のチェック：${todaySkip.map(labelOf).join('、')}`);
  L.push(`勉強時間：今週 ${st.total_hours}時間${st.target ? `（目標 ${st.target.min}〜${st.target.max}、最低 ${st.target.floor}）` : ''}`);
  for (const d of st.days.filter((x) => !x.future)) {
    L.push(`- ${md(d.date)}(${d.dow}) ${d.hours}h ${Object.entries(d.checks).map(([k, v]) => `${k}${v ? '○' : '×'}`).join(' ')}`);
  }
  const nw = weekOf(plan, addDays(mon, 7));
  const nwTasks = nw ? await weekTasks(env, nw.start) : [];
  if (nwTasks.length) L.push('', `## 来週 ${md(addDays(mon, 7))}〜`, ...nwTasks.map((t) => `- ${SIDE_LABEL[t.side] || t.side}：${t.text}（task_id: ${t.id}）`));
  const decs = (await allDecisions(env)).filter((d) => !d.done).slice(0, 8);
  if (decs.length) L.push('', '## 決めること（まだ決めていないもの、期限の順）', ...decs.map((d) => `- ${d.title}${d.due ? `（期限 ${md(d.due)}）` : ''} id: ${d.id}`));
  const dec = (plan?.decisionPoints || []).filter((d) => addDays(mon, 13) >= d.from && mon <= d.to);
  if (dec.length) L.push('', '## 判断ポイント（今週・来週）', ...dec.map((d) => `- ${d.title}：${d.text}`));
  // 個人的な方針は公開ファイルではなく同期データ（profile）にある
  const policy = await getRec(env, 'profile', 'policy');
  if (policy && !policy.del) {
    L.push('', '## 方針（本人が決めたこと）');
    for (const [label, key] of [['公務員', 'public'], ['民間', 'private'], ['保険ルール', 'insurance']]) {
      for (const x of policy[key] || []) L.push(`- ${label}：${x}`);
    }
  }
  L.push('', '## 民間の会社');
  for (const x of companies) L.push(`- ${x.name}（${x.stage}${x.memo ? `・${x.memo.slice(0, 40)}` : ''}）id: ${x.id}`);
  if (!companies.length) L.push('（まだなし）');
  const { results: evRows } = await env.DB.prepare("SELECT data FROM records WHERE coll = 'events'").all();
  const evs = evRows.map((r) => JSON.parse(r.data)).filter((e) => !e.del && e.date >= day && e.date <= addDays(day, 13))
    .sort((a, b) => (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')));
  L.push('', '## 予定（今日から2週間）');
  if (!evs.length) L.push('（なし）');
  const coName = Object.fromEntries(companies.map((c) => [c.id, c.name]));
  for (const e of evs) L.push(`- [${e.done ? 'x' : ' '}] ${md(e.date)}(${DOW[dowOf(e.date)]})${e.time ? ` ${e.time}` : ''} ${e.companyId && coName[e.companyId] ? `${coName[e.companyId]}：` : ''}${e.title}${e.memo ? `（${e.memo.slice(0, 40)}）` : ''} id: ${e.id}`);
  if (last?.next) L.push('', `## 前回の振り返り（${md(last.week)}〜の週）で決めた「来週やること」`, ...JSON.parse(last.next).map((x, i) => `${i + 1}. ${x}`));
  const qs = plan?.sundayRoutine || ['今週、数的処理を毎日やれたか', 'TACの講義が予定どおり進んだか', '新しい会社を1社探す（条件検索→四季報・OpenWorkで確認）'];
  L.push('', '## 日曜の振り返り（この順に1つずつ）', ...qs.map((q, i) => `${i + 1}. ${q}`));
  L.push(`判定ルール：${plan?.sundayRule || '1と2が守れていれば順調。崩れた週は、翌週の民間の予定を1つ減らして調整する。'}`);
  if (plan?.dailyBase) L.push(`毎日の土台：${plan.dailyBase}`);
  return L.join('\n');
}

// ---------- ローカル確認用：決まった動きをする偽物のモデル ----------
function mockClaude(messages, lastRound) {
  const last = messages[messages.length - 1];
  // ツールの結果が返ってきたら、まとめの返事をして終わる
  if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: '（テスト用）反映しました。' }] };
  }
  const text = String(last.content);
  const { day } = jstNow();
  const uses = [];
  const id = () => `toolu_${Math.random().toString(36).slice(2, 10)}`;
  const h = /(\d+(?:\.\d+)?)\s*時間/.exec(text);
  if (h) uses.push({ type: 'tool_use', id: id(), name: 'record_study_hours', input: { date: /昨日/.test(text) ? addDays(day, -1) : day, hours: Number(h[1]), mode: 'set', tags: /憲法/.test(text) ? ['憲法'] : null } });
  if (/数的/.test(text)) uses.push({ type: 'tool_use', id: id(), name: 'set_daily_check', input: { date: day, check: 'suuteki', done: true } });
  const co = /「(.+?)」.*追加/.exec(text);
  if (co) uses.push({ type: 'tool_use', id: id(), name: 'add_company', input: { name: co[1], stage: '未エントリー', memo: null } });
  if (/未来/.test(text)) uses.push({ type: 'tool_use', id: id(), name: 'record_study_hours', input: { date: addDays(day, 3), hours: 2, mode: 'set', tags: null } });
  if (/振り返り.*保存/.test(text)) uses.push({ type: 'tool_use', id: id(), name: 'save_weekly_review', input: { week_start: mondayOf(day), summary: 'テスト', next_actions: ['朝の数的処理を7日', 'TACを2コマ', '1社探す'] } });
  const ev = /予定.*「(.+?)」/.exec(text);
  if (ev) uses.push({ type: 'tool_use', id: id(), name: 'add_event', input: { date: /今日/.test(text) ? day : addDays(day, 2), time: /今日/.test(text) ? null : '14:00', title: ev[1], memo: null } });
  if (/状況/.test(text)) uses.push({ type: 'tool_use', id: id(), name: 'get_status', input: { week_start: null } });
  if (uses.length && !lastRound) return { stop_reason: 'tool_use', content: [{ type: 'text', text: '' }, ...uses].filter((b) => b.type !== 'text' || b.text) };
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: '（テスト用）こんにちは。記録や会社の追加を頼んでください。' }] };
}
// テスト用
export const __toolDefs = toolDefs;
