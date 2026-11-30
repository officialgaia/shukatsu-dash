// ⑤⑥⑦：週ごとの項目（都庁・民間。固定 ID で編集できる）、月ごとの目標、民間の予定、決めること
import * as S from './store.js';
import * as Sync from './sync.js';
import { esc, md, mdDow, addDays, today } from './util.js';

const SIDE = { tocho: '都庁', minkan: '民間' };
const NOTIFY = [['', '通知なし'], ['0', '当日の朝'], ['1', '1日前'], ['2', '2日前'], ['3', '3日前'], ['7', '7日前']];
let editWeek = null; // 編集中の週（月曜の日付）

// ---------- 共通 ----------
function chk(attr, id, on, inner) {
  return `<button class="chk ${on ? 'on' : ''}" ${attr}="${esc(id)}" aria-pressed="${!!on}"><span class="box" aria-hidden="true"></span><span>${inner}</span></button>`;
}

function weekEnd(w) {
  return w.kind === 'after' ? '9999-12-31' : addDays(w.start, 6);
}

/** その週の「月の目標」の月（YYYY-MM）。plan の month（例 "12月"）から決める。試験後は null */
export function monthKey(w) {
  const m = parseInt(w.month, 10);
  if (!m) return null;
  let y = Number(w.start.slice(0, 4));
  const sm = Number(w.start.slice(5, 7));
  if (sm === 12 && m === 1) y += 1;
  if (sm === 1 && m === 12) y -= 1;
  return `${y}-${String(m).padStart(2, '0')}`;
}

function companyName(id) {
  return id ? S.getCompany(id)?.name || '' : '';
}

function eventLine(e, withDate = true) {
  const co = companyName(e.companyId);
  return `${withDate ? `<span class="ev-time">${mdDow(e.date)}${e.time ? ` ${esc(e.time)}` : ''}</span>` : e.time ? `<span class="ev-time">${esc(e.time)}</span>` : ''}${co ? `${esc(co)}：` : ''}${esc(e.title)}`;
}

function decisionsIn(w) {
  return S.listDecisions().filter((d) => d.due && d.due >= w.start && d.due <= weekEnd(w));
}

// ---------- 週の中身 ----------
/** 同期データにまだ項目がない端末（トークン未設定）向け：plan.json の都庁の項目だけ */
function fallbackBody(w) {
  const items = w.tocho || [];
  if (!items.length) return '';
  return `<div class="group"><div class="group-h">都庁</div><ul class="checks">${items.map((t, i) => {
    const id = `${w.start}:tocho:${i}`;
    return `<li>${chk('data-week', id, S.isWeekChecked(id), esc(t))}</li>`;
  }).join('')}</ul></div>
  <p class="muted small">民間の項目と編集は、設定でトークンを入力すると使えます。</p>`;
}

function sideGroup(w, side, editing) {
  const list = S.listTasks(w.start, side);
  if (!list.length && !editing) return '';
  return `<div class="group"><div class="group-h">${SIDE[side]}</div><ul class="checks">${list.map((t, i) => editing
    ? `<li class="ev-row"><button class="tk-text" data-tkedit="${esc(t.id)}">${esc(t.text)}</button>
        <span class="th-move"><button data-tkmove="${esc(t.id)}:-1" ${i === 0 ? 'disabled' : ''} aria-label="上へ">↑</button><button data-tkmove="${esc(t.id)}:1" ${i === list.length - 1 ? 'disabled' : ''} aria-label="下へ">↓</button></span></li>`
    : `<li>${chk('data-task', t.id, t.done, esc(t.text))}</li>`).join('')}
    ${editing ? `<li><button class="restore tk-add" data-tkadd="${esc(w.start)}:${side}">＋ ${SIDE[side]}に追加</button></li>` : ''}
  </ul></div>`;
}

/** 週の項目：都庁・民間・民間の予定・この週が期限の決めること */
export function weekBody(w, { editable = false } = {}) {
  if (!S.hasTasks()) return fallbackBody(w);
  const editing = editable && editWeek === w.start;
  const evs = S.listMinkanEvents(w.start, weekEnd(w));
  const decs = decisionsIn(w);
  return `${sideGroup(w, 'tocho', editing)}${sideGroup(w, 'minkan', editing)}
    ${evs.length ? `<div class="group"><div class="group-h">民間の予定</div><ul class="checks">${evs.map((e) => `<li>${chk('data-evdone', e.id, e.done, eventLine(e))}</li>`).join('')}</ul></div>` : ''}
    ${decs.length ? `<div class="group"><div class="group-h">決めること</div><ul class="checks">${decs.map((d) => `<li>${chk('data-decdone', d.id, d.done, `${esc(d.title)}<small class="tk-due">期限 ${mdDow(d.due)}</small>`)}</li>`).join('')}</ul></div>` : ''}
    ${editable ? `<button class="restore" data-wkedit="${esc(w.start)}">${editing ? '編集を終える' : 'この週を編集'}</button>` : ''}`;
}

export function weekProgress(w) {
  if (!S.hasTasks()) {
    const items = w.tocho || [];
    return { done: items.filter((_, i) => S.isWeekChecked(`${w.start}:tocho:${i}`)).length, total: items.length };
  }
  const items = [...S.listTasks(w.start), ...decisionsIn(w)];
  return { done: items.filter((x) => x.done).length, total: items.length };
}

/** 月の見出しの下に出す、その月の目標（都庁・民間） */
export function monthGoals(w) {
  const key = monthKey(w);
  if (!key || !Sync.isConfigured()) return '';
  const rows = Object.entries(SIDE).map(([side, label]) => {
    const g = S.getGoal(key, side);
    return `<button class="goal-row" data-goal="${key}:${side}"><span class="goal-l">${label}</span><span class="${g ? '' : 'muted'}">${g ? esc(g) : '目標を入れる'}</span></button>`;
  }).join('');
  return `<div class="goals"><div class="group-h">${Number(key.slice(5))}月の目標</div>${rows}</div>`;
}

function taskForm(t, week, side) {
  const isNew = !t;
  return `<form method="dialog" id="tkForm">
    <h2>${isNew ? '項目を追加' : '項目を編集'}（${md(week)}〜の週）</h2>
    <label>やること<textarea name="text" rows="2" required>${esc(t?.text || '')}</textarea></label>
    <label>区分<select name="side">${Object.entries(SIDE).map(([k, l]) => `<option value="${k}" ${(t?.side || side) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <div class="dlg-actions">
      ${isNew ? '' : '<button type="button" class="btn danger" id="tkDel">削除</button>'}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" id="tkCancel">やめる</button>
      <button type="submit" class="btn">保存</button>
    </div>
  </form>`;
}

/** 週の項目・目標・予定・決めることのチェックと編集。dlg は画面にある dialog */
export function bindWeekly(root, dlg, rerender) {
  const $ = (s, r = document) => r.querySelector(s);
  root.querySelectorAll('[data-week]').forEach((b) => b.addEventListener('click', () => S.toggleWeek(b.dataset.week)));
  root.querySelectorAll('[data-task]').forEach((b) => b.addEventListener('click', () => S.toggleTask(b.dataset.task)));
  root.querySelectorAll('[data-decdone]').forEach((b) => b.addEventListener('click', () => {
    const d = S.getDecision(b.dataset.decdone);
    if (d) S.upsertDecision({ ...d, done: !d.done });
  }));
  root.querySelectorAll('[data-evdone]').forEach((b) => b.addEventListener('click', () => {
    const e = S.getEvent(b.dataset.evdone);
    if (e) S.upsertEvent({ ...e, done: !e.done });
  }));
  root.querySelectorAll('[data-wkedit]').forEach((b) => b.addEventListener('click', () => {
    editWeek = editWeek === b.dataset.wkedit ? null : b.dataset.wkedit;
    rerender();
  }));
  root.querySelectorAll('[data-tkmove]').forEach((b) => b.addEventListener('click', () => {
    const [id, dir] = b.dataset.tkmove.split(':');
    S.moveTask(id, Number(dir));
  }));
  if (!dlg) return;
  const openTask = (id, week, side) => {
    const t = id ? S.getTask(id) : null;
    week = t?.week || week;
    dlg.innerHTML = taskForm(t, week, side);
    dlg.showModal();
    $('#tkCancel', dlg).addEventListener('click', () => dlg.close());
    $('#tkDel', dlg)?.addEventListener('click', () => {
      if (confirm(`「${t.text}」を削除しますか？`)) { dlg.close(); S.deleteTask(id); }
    });
    $('#tkForm', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const text = String(f.get('text')).trim();
      if (!text) return;
      dlg.close();
      S.upsertTask({ ...(t || { done: false }), id: id || undefined, week, side: String(f.get('side')), text });
    });
  };
  root.querySelectorAll('[data-tkedit]').forEach((b) => b.addEventListener('click', () => openTask(b.dataset.tkedit)));
  root.querySelectorAll('[data-tkadd]').forEach((b) => b.addEventListener('click', () => {
    const [week, side] = b.dataset.tkadd.split(':');
    openTask(null, week, side);
  }));
  root.querySelectorAll('[data-goal]').forEach((b) => b.addEventListener('click', () => {
    const [month, side] = b.dataset.goal.split(':');
    dlg.innerHTML = `<form method="dialog" id="glForm">
      <h2>${Number(month.slice(5))}月の目標（${SIDE[side]}）</h2>
      <label>目標<textarea name="text" rows="3">${esc(S.getGoal(month, side))}</textarea></label>
      <div class="dlg-actions"><span class="spacer"></span>
        <button type="button" class="btn ghost" id="glCancel">やめる</button>
        <button type="submit" class="btn">保存</button></div>
    </form>`;
    dlg.showModal();
    $('#glCancel', dlg).addEventListener('click', () => dlg.close());
    $('#glForm', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      dlg.close();
      S.setGoal(month, side, String(new FormData(e.target).get('text') || '').trim());
    });
  }));
}

// ---------- 決めること ----------
function decisionRow(d) {
  const late = !d.done && d.due && d.due < today();
  return `<li class="ev-row">${chk('data-decdone', d.id, d.done, `${esc(d.title)}${d.due ? `<small class="tk-due ${late ? 'late' : ''}">期限 ${mdDow(d.due)}${late ? '（過ぎています）' : ''}</small>` : ''}${d.memo ? `<small class="tk-memo">${esc(d.memo)}</small>` : ''}`)}
    <button class="ev-edit" data-dec="${esc(d.id)}" aria-label="「${esc(d.title)}」を編集">編集</button></li>`;
}

/** ホームに出す「次に決めること」（1件） */
export function nextDecisionCard() {
  const next = S.listDecisions().find((d) => !d.done);
  if (!next) return '';
  return `<section class="sec"><h2>次に決めること<a class="h-link" href="#/decisions">一覧</a></h2>
    <ul class="checks">${decisionRow(next)}</ul>${next.note ? `<p class="muted small">${esc(next.note)}</p>` : ''}</section>`;
}

export function decisionsView() {
  const all = S.listDecisions();
  const open = all.filter((d) => !d.done);
  const done = all.filter((d) => d.done);
  if (!Sync.isConfigured() && !all.length) {
    return '<h1 class="page-h">決めること</h1><p class="muted">決めることは同期データにあります。設定でトークンを入力してください。</p>';
  }
  return `<div class="page-h-row"><h1 class="page-h">決めること</h1><button class="btn small-btn" id="decAdd">追加</button></div>
    <p class="muted small">期限が近い順です。決まったらチェックし、「編集」で決めた内容をメモできます。</p>
    <section class="sec"><h2>まだ決めていない<span class="h-sub">${open.length}件</span></h2>
      ${open.length ? `<ul class="checks">${open.map(decisionRow).join('')}</ul>` : '<p class="muted small empty-line">ありません</p>'}</section>
    ${done.length ? `<section class="sec"><h2>決定済み<span class="h-sub">${done.length}件</span></h2><ul class="checks">${done.map(decisionRow).join('')}</ul></section>` : ''}
    <dialog id="decDlg"></dialog>`;
}

function decisionForm(d) {
  const isNew = !d;
  d = d || { title: '', due: '', note: '', memo: '', done: false };
  return `<form method="dialog" id="decForm">
    <h2>${isNew ? '決めることを追加' : '決めることを編集'}</h2>
    <label>決めること<input name="title" required value="${esc(d.title)}" autocomplete="off"></label>
    <label>期限<input type="date" name="due" value="${esc(d.due || '')}"></label>
    <label>説明<textarea name="note" rows="3">${esc(d.note || '')}</textarea></label>
    <label>決めた内容<textarea name="memo" rows="2" placeholder="決まったら書いておく">${esc(d.memo || '')}</textarea></label>
    <label class="inline-chk"><input type="checkbox" name="done" ${d.done ? 'checked' : ''}> 決定済み</label>
    <div class="dlg-actions">
      ${isNew ? '' : '<button type="button" class="btn danger" id="decDel">削除</button>'}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" id="decCancel">やめる</button>
      <button type="submit" class="btn">保存</button>
    </div>
  </form>`;
}

export function bindDecisions(root, dlg) {
  const $ = (s, r = document) => r.querySelector(s);
  root.querySelectorAll('[data-decdone]').forEach((b) => b.addEventListener('click', () => {
    const d = S.getDecision(b.dataset.decdone);
    if (d) S.upsertDecision({ ...d, done: !d.done });
  }));
  if (!dlg) return;
  const open = (id) => {
    const d = id ? S.getDecision(id) : null;
    dlg.innerHTML = decisionForm(d);
    dlg.showModal();
    $('#decCancel', dlg).addEventListener('click', () => dlg.close());
    $('#decDel', dlg)?.addEventListener('click', () => {
      if (confirm(`「${d.title}」を削除しますか？`)) { dlg.close(); S.deleteDecision(id); }
    });
    $('#decForm', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const title = String(f.get('title')).trim();
      if (!title) return;
      dlg.close();
      S.upsertDecision({ ...(d || {}), id: id || undefined, title, due: String(f.get('due') || '') || null,
        note: String(f.get('note') || '').trim(), memo: String(f.get('memo') || '').trim(), done: f.get('done') === 'on' });
    });
  };
  $('#decAdd')?.addEventListener('click', () => open(null));
  root.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => open(b.dataset.dec)));
}

// ---------- 民間の予定（会社タブ） ----------
/** 会社の一覧の下に出す予定の一覧（今日以降） */
export function minkanEventsSection() {
  const list = S.listMinkanEvents(today());
  return `<section class="sec"><h2>民間の予定<button class="h-link" id="mkAdd">追加</button></h2>
    ${list.length ? `<ul class="checks">${list.map((e) => `<li class="ev-row">${chk('data-evdone', e.id, e.done, eventLine(e))}
      <button class="ev-edit" data-mkev="${esc(e.id)}" aria-label="「${esc(e.title)}」を編集">編集</button></li>`).join('')}</ul>`
      : '<p class="muted small empty-line">これからの予定はありません。説明会・ES締切・面接などを入れておくと、週チェックと通知に出ます。</p>'}
  </section>`;
}

/** 会社ごとの次の予定（一覧の1行に出す） */
export function nextCompanyEvent(companyId) {
  return S.listCompanyEvents(companyId).find((e) => e.date >= today() && !e.done) || null;
}

export function companyEventsList(companyId) {
  const list = S.listCompanyEvents(companyId);
  if (!list.length) return '';
  return `<div class="group"><div class="group-h">この会社の予定</div><ul class="plain-list">${list.map((e) => `<li class="${e.done || e.date < today() ? 'muted' : ''}">${eventLine(e)}</li>`).join('')}</ul></div>`;
}

export function minkanEventForm(e, companyId) {
  const isNew = !e;
  e = e || { title: '', date: today(), time: '', companyId: companyId || '', notifyDays: 1 };
  const cos = S.listCompanies().sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const nd = e.notifyDays === null || e.notifyDays === undefined ? '' : String(e.notifyDays);
  return `<form method="dialog" id="mkForm">
    <h2>${isNew ? '民間の予定を追加' : '民間の予定を編集'}</h2>
    <label>会社<select name="companyId"><option value="">（会社なし）</option>${cos.map((c) => `<option value="${esc(c.id)}" ${e.companyId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>内容<input name="title" required value="${esc(e.title)}" autocomplete="off" placeholder="例：ES締切、一次面接"></label>
    <div class="row2">
      <label>日付<input type="date" name="date" required value="${esc(e.date)}"></label>
      <label>時刻（任意）<input type="time" name="time" value="${esc(e.time || '')}" step="300"></label>
    </div>
    <label>通知<select name="notifyDays">${NOTIFY.map(([v, l]) => `<option value="${v}" ${nd === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="muted small">通知は、設定で通知をオンにしている端末に朝の時刻に届きます。</p>
    <div class="dlg-actions">
      ${isNew ? '' : '<button type="button" class="btn danger" id="mkDel">削除</button>'}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" id="mkCancel">やめる</button>
      <button type="submit" class="btn">保存</button>
    </div>
  </form>`;
}

export function openMinkanEvent(dlg, id, companyId) {
  const $ = (s, r = document) => r.querySelector(s);
  const e = id ? S.getEvent(id) : null;
  dlg.innerHTML = minkanEventForm(e, companyId);
  dlg.showModal();
  $('#mkCancel', dlg).addEventListener('click', () => dlg.close());
  $('#mkDel', dlg)?.addEventListener('click', () => {
    if (confirm(`「${e.title}」を削除しますか？`)) { dlg.close(); S.deleteEvent(id); }
  });
  $('#mkForm', dlg).addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const title = String(f.get('title')).trim();
    const date = String(f.get('date'));
    if (!title || !date) return;
    dlg.close();
    const nd = String(f.get('notifyDays'));
    S.upsertEvent({ ...(e || {}), id: id || undefined, kind: 'minkan', companyId: String(f.get('companyId')) || null,
      title, date, time: String(f.get('time') || '') || null, notifyDays: nd === '' ? null : Number(nd) });
  });
}

export function bindMinkanEvents(root, dlg) {
  root.querySelectorAll('[data-evdone]').forEach((b) => b.addEventListener('click', () => {
    const e = S.getEvent(b.dataset.evdone);
    if (e) S.upsertEvent({ ...e, done: !e.done });
  }));
  root.querySelector('#mkAdd')?.addEventListener('click', () => openMinkanEvent(dlg, null));
  root.querySelectorAll('[data-mkev]').forEach((b) => b.addEventListener('click', () => openMinkanEvent(dlg, b.dataset.mkev)));
}
