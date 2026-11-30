// 1日の型（③）：期間ごと・曜日ごとの「予定あり／予定なし」と、1日ごとの上書き
import * as S from './store.js';
import * as Sync from './sync.js';
import { esc, md, dow, parseYmd } from './util.js';

const DOW_LABELS = ['日', '月', '火', '水', '木', '金', '土'];
const CHOICE_LABEL = { busy: '予定あり', free: '予定なし' };

/** 「3〜4時間(メモ)」のような時間 → その時間の日の中身（plan.dayPlan.hourContents） */
export function contentFor(plan, hours) {
  const base = String(hours || '').replace(/[（(].*$/, '').trim();
  return (plan.dayPlan?.hourContents || []).find((h) => h.match.includes(base)) || null;
}

/** その日の型：期間・曜日・選択・上書きをまとめる */
export function dayInfo(plan, day) {
  const period = S.periodFor(day);
  const w = parseYmd(day).getDay();
  const slot = period?.days?.[w] || null;
  const dp = S.getDayPlan(day);
  return { period, slot, dp, choice: dp.choice || null };
}

function optionHtml(plan, kind, hours, selected) {
  const c = contentFor(plan, hours);
  return `<button class="dp-opt ${selected ? 'on' : ''}" data-dpchoice="${kind}" aria-pressed="${selected}">
    <span class="dp-head"><span class="dp-kind">${CHOICE_LABEL[kind]}</span><b>${esc(hours)}</b></span>
    ${c ? `<span class="dp-text">${esc(c.text)}</span>` : ''}
  </button>`;
}

/** ホームの「今日」の一番上に出す */
export function dayPlanBlock(plan, day) {
  const { period, slot, dp, choice } = dayInfo(plan, day);
  const commute = plan.dayPlan?.commute ? `<p class="dp-commute">${esc(plan.dayPlan.commute)}</p>` : '';

  // 上書きがある日は、それを出す
  if (dp.hours || dp.todo) {
    const c = dp.todo ? null : contentFor(plan, dp.hours);
    return `<div class="dayplan">
      <p class="dp-meta">${period ? esc(period.name) : '期間なし'}・${dow(day)}曜<span class="dp-tag">この日だけ変更</span><button class="h-link" id="dpEdit">直す</button></p>
      <div class="dp-opt on static"><span class="dp-head"><span class="dp-kind">目安</span><b>${esc(dp.hours || (slot && choice ? slot[choice] : '—'))}</b></span>
        <span class="dp-text">${esc(dp.todo || c?.text || '')}</span></div>
      ${commute}
    </div>`;
  }
  if (!period || !slot) {
    return `<div class="dayplan"><p class="dp-meta">この日の期間がありません<a class="h-link" href="#/periods">期間を追加</a></p>${commute}</div>`;
  }
  // 選んでいない日は2つを並べる。選んだ日はそれだけ
  const opts = choice
    ? optionHtml(plan, choice, slot[choice], true)
    : optionHtml(plan, 'busy', slot.busy, false) + optionHtml(plan, 'free', slot.free, false);
  return `<div class="dayplan">
    <p class="dp-meta">${esc(period.name)}・${dow(day)}曜${choice ? '' : '<span class="dp-hint">どちらか選ぶ</span>'}<button class="h-link" id="dpEdit">直す</button></p>
    <div class="dp-opts ${choice ? '' : 'two'}">${opts}</div>
    ${choice ? '<button class="restore" id="dpUnchoose">選び直す</button>' : ''}
    ${commute}
  </div>`;
}

function editForm(plan, day) {
  const { slot, dp, choice } = dayInfo(plan, day);
  const base = dp.hours || (slot && choice ? slot[choice] : '');
  return `<form method="dialog" id="dpForm">
    <h2>${md(day)}（${dow(day)}）の型を直す</h2>
    <label>目安の時間<input name="hours" value="${esc(dp.hours || '')}" placeholder="${esc(base || '例：1時間')}" autocomplete="off"></label>
    <label>やること<textarea name="todo" rows="3" placeholder="例：面接があるので、数的処理だけ">${esc(dp.todo || '')}</textarea></label>
    <p class="muted small">空のままなら、型どおりに表示します。</p>
    <div class="dlg-actions">
      ${dp.hours || dp.todo ? '<button type="button" class="btn danger" id="dpReset">型に戻す</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" id="dpCancel">やめる</button>
      <button type="submit" class="btn">保存</button>
    </div>
  </form>`;
}

export function bindDayPlan(plan, day) {
  const $ = (s, r = document) => r.querySelector(s);
  document.querySelectorAll('[data-dpchoice]').forEach((b) => b.addEventListener('click', () => {
    if (!S.getDayPlan(day).choice) S.setDayPlan(day, { choice: b.dataset.dpchoice });
  }));
  $('#dpUnchoose')?.addEventListener('click', () => S.setDayPlan(day, { choice: null }));
  $('#dpEdit')?.addEventListener('click', () => {
    const dlg = $('#evDlg');
    if (!dlg) return;
    dlg.innerHTML = editForm(plan, day);
    dlg.showModal();
    $('#dpCancel', dlg).addEventListener('click', () => dlg.close());
    $('#dpReset', dlg)?.addEventListener('click', () => { dlg.close(); S.setDayPlan(day, { hours: null, todo: null }); });
    $('#dpForm', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      dlg.close();
      S.setDayPlan(day, { hours: String(f.get('hours') || '').trim() || null, todo: String(f.get('todo') || '').trim() || null });
    });
  });
}

// ---------- 期間の一覧と編集（設定から開く） ----------
export function periodsView(plan) {
  const list = S.listPeriods();
  const hc = plan.dayPlan?.hourContents || [];
  return `
    <div class="page-h-row"><h1 class="page-h">期間と1日の型</h1><button class="btn small-btn" id="addPeriod">追加</button></div>
    <p class="muted small">期間ごとに、曜日別の「予定あり／予定なし」の時間を決めます。期間が重なっているときは、あとから始まる方を使います。</p>
    ${list.length ? `<ul class="colist">${list.map((p) => `<li><button data-period="${esc(p.id)}">
      <span class="co-main"><b>${esc(p.name)}</b><small>${md(p.from)}〜${md(p.to)}</small></span><span class="stage">編集</span></button></li>`).join('')}</ul>`
      : `<p class="muted">${Sync.isConfigured() ? 'まだ期間がありません。' : '期間は同期データにあります。設定でトークンを入力すると表示されます。'}</p>`}
    <section class="card"><h2>時間ごとの中身</h2>
      <dl class="tiers">${hc.map((h) => `<dt>${esc(h.label)}</dt><dd>${esc(h.text)}</dd>`).join('')}</dl>
      ${plan.dayPlan?.commute ? `<p class="note">${esc(plan.dayPlan.commute)}</p>` : ''}
      ${plan.dayPlan?.weeklyQuota ? `<p class="note">${esc(plan.dayPlan.weeklyQuota)}</p>` : ''}
    </section>
    <dialog id="pDlg"></dialog>`;
}

function periodForm(p) {
  const isNew = !p;
  const days = p?.days || DOW_LABELS.map(() => ({ busy: '', free: '' }));
  return `<form method="dialog" id="pForm">
    <h2>${isNew ? '期間を追加' : '期間を編集'}</h2>
    <label>名前<input name="name" required value="${esc(p?.name || '')}" placeholder="例：冬休み" autocomplete="off"></label>
    <div class="row2">
      <label>開始日<input type="date" name="from" required value="${esc(p?.from || '')}"></label>
      <label>終了日<input type="date" name="to" required value="${esc(p?.to || '')}"></label>
    </div>
    <table class="ptable"><thead><tr><th></th><th>予定あり</th><th>予定なし</th></tr></thead><tbody>
      ${days.map((d, i) => `<tr><th>${DOW_LABELS[i]}</th>
        <td><input name="busy${i}" value="${esc(d.busy)}" placeholder="例：3〜4時間"></td>
        <td><input name="free${i}" value="${esc(d.free)}" placeholder="例：8時間"></td></tr>`).join('')}
    </tbody></table>
    <button type="button" class="restore" id="pCopyMon">月曜の時間を全曜日にコピー</button>
    <div class="dlg-actions">
      ${isNew ? '' : '<button type="button" class="btn danger" id="pDel">削除</button>'}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" id="pCancel">やめる</button>
      <button type="submit" class="btn">保存</button>
    </div>
  </form>`;
}

export function bindPeriods() {
  const $ = (s, r = document) => r.querySelector(s);
  const dlg = $('#pDlg');
  if (!dlg) return;
  const open = (id) => {
    const p = id ? S.getPeriod(id) : null;
    dlg.innerHTML = periodForm(p);
    dlg.showModal();
    $('#pCancel', dlg).addEventListener('click', () => dlg.close());
    $('#pDel', dlg)?.addEventListener('click', () => {
      if (confirm(`「${p.name}」を削除しますか？`)) { dlg.close(); S.deletePeriod(id); }
    });
    $('#pCopyMon', dlg).addEventListener('click', () => {
      const f = $('#pForm', dlg);
      for (let i = 0; i < 7; i++) { f[`busy${i}`].value = f.busy1.value; f[`free${i}`].value = f.free1.value; }
    });
    $('#pForm', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const from = String(f.get('from')), to = String(f.get('to'));
      if (to < from) { alert('終了日は開始日より後にしてください'); return; }
      const days = DOW_LABELS.map((_, i) => ({ busy: String(f.get(`busy${i}`) || '').trim(), free: String(f.get(`free${i}`) || '').trim() }));
      dlg.close();
      S.upsertPeriod({ id: id || undefined, name: String(f.get('name')).trim(), from, to, days });
    });
  };
  $('#addPeriod')?.addEventListener('click', () => open(null));
  document.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => open(b.dataset.period)));
}
