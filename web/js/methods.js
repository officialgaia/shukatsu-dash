// ② 科目ごとの勉強法（plan.json の subjects.*.method）。科目をタップするとダイアログで読める
import { esc } from './util.js';

function senmonHtml(m, name) {
  const ol = (arr) => `<ol class="plain-ol">${(arr || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`;
  const sec = (title, body) => (body ? `<h3>${esc(title)}</h3>${body}` : '');
  return `${m.科目?.[name] ? `<p class="mt-key">${esc(m.科目[name])}</p>` : ''}
    ${['講義期', '答案期'].map((k) => (m[k] ? sec(m[k].title, ol(m[k].steps)) : '')).join('')}
    ${m.共通の流れ ? sec('専門記述（共通の流れ）', ol(m.共通の流れ)) : ''}
    ${m.知らない判例やテーマが出たときの書き方 ? sec('知らない判例やテーマが出たときの書き方', `<p>${esc(m.知らない判例やテーマが出たときの書き方)}</p>`) : ''}
    ${m.最近の重要判例 ? sec('最近の重要判例', `<p>${esc(m.最近の重要判例)}</p>`) : ''}
    ${m['3月中旬〜本番'] ? sec('3月中旬〜本番', ol(m['3月中旬〜本番'])) : ''}
    ${m.テーマ選び ? sec('テーマ選び', `<p>${esc(m.テーマ選び)}</p>`) : ''}`;
}

/** name の勉強法（専門記述の科目か、教養・論文の項目） */
export function methodHtml(plan, name) {
  const sm = plan.subjects?.senmon?.method;
  if (sm?.科目?.[name]) return senmonHtml(sm, name);
  const k = plan.subjects?.kyoyo?.method?.[name];
  return k ? k.map((x) => `<p>${esc(x)}</p>`).join('') : '';
}

/** 勉強法のある科目の一覧（タップで開く） */
export function methodChips(plan, kind) {
  const m = plan.subjects?.[kind]?.method;
  const names = kind === 'senmon' ? Object.keys(m?.科目 || {}) : Object.keys(m || {});
  if (!names.length) return '';
  return `<p class="muted small mt-h">勉強法（タップで開く）</p><div class="tags">${names.map((n) => `<button class="chip" data-method="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
}

export function bindMethods(plan, root, dlg) {
  if (!dlg) return;
  root.querySelectorAll('[data-method]').forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault();
    const name = b.dataset.method;
    dlg.innerHTML = `<form method="dialog" class="method-dlg"><h2>${esc(name)}の勉強法</h2>${methodHtml(plan, name)}
      <div class="dlg-actions"><span class="spacer"></span><button class="btn">閉じる</button></div></form>`;
    dlg.showModal();
  }));
}
