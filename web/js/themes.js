// ① 専門記述のテーマ一覧と3段階チェック（骨組み → 書けた → 覚えた）
import * as S from './store.js';
import * as Sync from './sync.js';
import { esc } from './util.js';

const KIND = { full: '完成答案', frame: '骨組みだけ' };
const STEP_LABELS = ['骨組み', '書けた', '覚えた']; // stage 1〜3
let filter = 'all';
let reorder = false;

function targets(plan) {
  return plan.subjects?.senmon?.targets || [];
}

/**
 * 科目ごとの進み具合
 *  骨組み：骨組み以上まで進んだテーマ数 ／ 目標の全テーマ数（完成答案＋骨組みだけ）
 *  覚えた：「覚えた」まで行った完成答案の数 ／ 目標の完成答案数
 */
export function progress(plan) {
  return targets(plan).map((t) => {
    const list = S.listThemes(t.subject);
    return {
      subject: t.subject,
      registered: list.length,
      framed: list.filter((x) => (x.stage || 0) >= 1).length,
      frameTarget: t.full + t.frame,
      learned: list.filter((x) => x.kind === 'full' && (x.stage || 0) >= 3).length,
      fullTarget: t.full,
    };
  });
}

function progressText(p) {
  return `骨組み ${p.framed}/${p.frameTarget}${p.fullTarget ? `・覚えた ${p.learned}/${p.fullTarget}` : ''}`;
}

/** ホームに出す小さな進み具合 */
export function themesSummary(plan) {
  if (!targets(plan).length) return '';
  const rows = progress(plan);
  return `<section class="sec">
    <h2>専門記述<a class="h-link" href="#/themes">テーマ一覧</a></h2>
    <ul class="th-sum">${rows.map((p) => `<li><a href="#/themes" data-thsubject="${esc(p.subject)}"><span>${esc(p.subject)}</span><span class="th-sum-n">${progressText(p)}</span></a></li>`).join('')}</ul>
  </section>`;
}

function ovals(t) {
  const max = t.kind === 'frame' ? 1 : 3;
  return `<span class="th-ovals" role="group" aria-label="「${esc(t.title)}」の段階">${STEP_LABELS.map((label, i) => {
    const step = i + 1;
    if (step > max) return '<span class="th-oval-gap"></span>';
    const on = (t.stage || 0) >= step;
    return `<button class="th-oval ${on ? 'on' : ''}" data-thstage="${esc(t.id)}:${step}" aria-pressed="${on}" aria-label="${label}"><span class="box" aria-hidden="true"></span></button>`;
  }).join('')}</span>`;
}

function subjectBlock(plan, subject) {
  const list = S.listThemes(subject);
  const p = progress(plan).find((x) => x.subject === subject);
  return `<section class="sec th-block">
    <h2>${esc(subject)}<span class="h-sub">${p ? progressText(p) : ''}</span>${plan.subjects?.senmon?.method?.科目?.[subject] ? `<button class="h-link" data-method="${esc(subject)}">勉強法</button>` : ''}</h2>
    ${list.length ? `<div class="th-cols"><span></span><span class="th-col-labels">${STEP_LABELS.map((l) => `<span>${l}</span>`).join('')}</span></div>
      <ul class="th-list">${list.map((t, i) => `<li class="th-row">
        <button class="th-title" data-thedit="${esc(t.id)}"><span>${esc(t.title)}</span><small>${KIND[t.kind] || ''}</small></button>
        ${reorder
          ? `<span class="th-move"><button data-thmove="${esc(t.id)}:-1" ${i === 0 ? 'disabled' : ''} aria-label="上へ">↑</button><button data-thmove="${esc(t.id)}:1" ${i === list.length - 1 ? 'disabled' : ''} aria-label="下へ">↓</button></span>`
          : ovals(t)}
      </li>`).join('')}</ul>`
      : '<p class="muted small empty-line">まだテーマがありません。講義が進んだら「追加」から入れましょう。</p>'}
  </section>`;
}

export function themesView(plan) {
  const subjects = targets(plan).map((t) => t.subject);
  if (!Sync.isConfigured() && !S.listThemes().length) {
    return `<h1 class="page-h">専門記述</h1><p class="muted">テーマは同期データに保存します。設定でトークンを入力してください。</p>`;
  }
  const shown = filter === 'all' ? subjects : [filter];
  return `
    <div class="page-h-row"><h1 class="page-h">専門記述</h1>
      <div class="head-actions"><button id="thReorder">${reorder ? '並べ替えを終える' : '並べ替え'}</button><button class="btn small-btn" id="thAdd">追加</button></div></div>
    ${plan.subjects?.senmon?.note ? `<p class="muted small">${esc(plan.subjects.senmon.note)}</p>` : ''}
    <div class="seg th-seg" role="tablist">
      ${['all', ...subjects].map((s) => `<button data-thfilter="${esc(s)}" class="${filter === s ? 'on' : ''}">${s === 'all' ? 'すべて' : esc(s)}</button>`).join('')}
    </div>
    ${shown.map((s) => subjectBlock(plan, s)).join('')}
    <dialog id="thDlg"></dialog>`;
}

function themeForm(plan, t) {
  const isNew = !t;
  const subjects = targets(plan).map((x) => x.subject);
  t = t || { title: '', subject: filter !== 'all' ? filter : subjects[0], kind: 'full', stage: 0 };
  return `<form method="dialog" id="thForm">
    <h2>${isNew ? 'テーマを追加' : 'テーマを編集'}</h2>
    <label>テーマ<input name="title" required value="${esc(t.title)}" autocomplete="off" placeholder="例：表現の自由と事前抑制"></label>
    <label>科目<select name="subject">${subjects.map((s) => `<option ${t.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
    <fieldset class="seg"><legend>区分</legend>
      ${Object.entries(KIND).map(([k, l]) => `<label><input type="radio" name="kind" value="${k}" ${t.kind === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}
    </fieldset>
    <label>段階<select name="stage">${['未着手', ...STEP_LABELS].map((l, i) => `<option value="${i}" ${Number(t.stage || 0) === i ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="muted small">骨組みだけのテーマは「骨組み」までです。</p>
    <div class="dlg-actions">
      ${isNew ? '' : '<button type="button" class="btn danger" id="thDel">削除</button>'}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" id="thCancel">やめる</button>
      <button type="submit" class="btn">保存</button>
    </div>
  </form>`;
}

export function bindThemes(plan, rerender) {
  const $ = (s, r = document) => r.querySelector(s);
  document.querySelectorAll('[data-thfilter]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.thfilter; rerender(); }));
  $('#thReorder')?.addEventListener('click', () => { reorder = !reorder; rerender(); });
  document.querySelectorAll('[data-thstage]').forEach((b) => b.addEventListener('click', () => {
    const [id, step] = b.dataset.thstage.split(':');
    const t = S.getTheme(id);
    if (!t) return;
    const s = Number(step);
    // 塗ってある一番上の楕円をもう一度押すと、1段階戻す
    S.setThemeStage(id, (t.stage || 0) === s ? s - 1 : s);
  }));
  document.querySelectorAll('[data-thmove]').forEach((b) => b.addEventListener('click', () => {
    const [id, dir] = b.dataset.thmove.split(':');
    S.moveTheme(id, Number(dir));
  }));
  const dlg = $('#thDlg');
  const open = (id) => {
    const t = id ? S.getTheme(id) : null;
    dlg.innerHTML = themeForm(plan, t);
    dlg.showModal();
    $('#thCancel', dlg).addEventListener('click', () => dlg.close());
    $('#thDel', dlg)?.addEventListener('click', () => {
      if (confirm(`「${t.title}」を削除しますか？`)) { dlg.close(); S.deleteTheme(id); }
    });
    $('#thForm', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const title = String(f.get('title')).trim();
      if (!title) return;
      dlg.close();
      const subject = String(f.get('subject'));
      // 科目を変えたときは、移った先の科目の最後に並ぶ（store 側で処理）
      S.upsertTheme({ ...(t || {}), id: id || undefined, title, subject, kind: String(f.get('kind')), stage: Number(f.get('stage')) });
    });
  };
  $('#thAdd')?.addEventListener('click', () => open(null));
  document.querySelectorAll('[data-thedit]').forEach((b) => b.addEventListener('click', () => open(b.dataset.thedit)));
}

/** ホームの進み具合から開いたとき、その科目に絞る */
export function bindThemesSummary() {
  document.querySelectorAll('[data-thsubject]').forEach((a) => a.addEventListener('click', () => { filter = a.dataset.thsubject; }));
}
