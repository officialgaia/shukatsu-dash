// 非公開のデータ（会社名・個人的な方針など）を D1 に1回だけ入れる。
//   node scripts/seed-private.mjs ../private/seed.json --remote   … 本番
//   node scripts/seed-private.mjs ../private/seed.json --local    … 手元の確認用
//   --dry-run を付けると、件数だけ表示して書き込まない
//
// ・private/ は .gitignore 済み。中身はリポジトリにもチャットにも出さない
// ・すでに D1 にあるもの（同じ ID）は上書きしない（INSERT OR IGNORE）。何度実行しても二重にならない
// ・本番に入れる前に、必ずバックアップを取る：
//     npx wrangler d1 export shukatsu-dash --remote --output=../backups/<日付>.sql
//
// seed.json の形：
// {
//   "policy":    { "public": ["..."], "private": ["..."], "insurance": ["..."] },
//   "companies": [ { "id": "seed-1", "name": "...", "stage": "未エントリー", "memo": "..." } ],
//   "periods":   [ { "id": "p-...", "name": "冬休み", "from": "YYYY-MM-DD", "to": "YYYY-MM-DD",
//                    "days": [ { "busy": "予定ありの時間", "free": "予定なしの時間" } × 7（日〜土） ] } ],
//   "tasks":     [ { "id": "t-...", "week": "週の月曜", "side": "minkan", "text": "..." } ],
//   "decisions": [ { "id": "d-...", "title": "...", "note": "...", "due": "YYYY-MM-DD", "memo": "" } ]
// }
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [file, ...flags] = process.argv.slice(2);
if (!file || !(flags.includes('--remote') || flags.includes('--local'))) {
  console.error('使い方: node scripts/seed-private.mjs <seed.json> --remote|--local [--dry-run]');
  process.exit(1);
}
const data = JSON.parse(readFileSync(file, 'utf8'));
const STAGES = ['未エントリー', 'ES', '面接', '内定', '見送り'];
const now = Date.now();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const rows = [];

if (data.policy) {
  const p = data.policy;
  const clean = (a) => (Array.isArray(a) ? a.map(String).filter(Boolean) : []);
  rows.push(['profile', 'policy', { public: clean(p.public), private: clean(p.private), insurance: clean(p.insurance) }]);
}
(data.companies || []).forEach((c, i) => {
  const name = String(c.name || '').trim();
  if (!name) return;
  const id = String(c.id || `seed-${i + 1}`);
  const stage = STAGES.includes(c.stage) ? c.stage : STAGES[0];
  rows.push(['companies', id, { id, name, stage, memo: String(c.memo || '') }]);
});

(data.periods || []).forEach((p) => {
  const id = String(p.id || '').trim();
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(p.from) || !/^\d{4}-\d{2}-\d{2}$/.test(p.to) || !Array.isArray(p.days) || p.days.length !== 7) return;
  const days = p.days.map((x) => ({ busy: String(x.busy || ''), free: String(x.free || '') }));
  rows.push(['periods', id, { id, name: String(p.name || ''), from: p.from, to: p.to, days }]);
});

const SIDES = ['tocho', 'minkan'];
(data.tasks || []).forEach((t) => {
  const id = String(t.id || '').trim();
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(t.week) || !SIDES.includes(t.side) || !String(t.text || '').trim()) return;
  rows.push(['tasks', id, { id, week: t.week, side: t.side, text: String(t.text).trim(), order: Number(t.order) || 0, done: false }]);
});
(data.decisions || []).forEach((d) => {
  const id = String(d.id || '').trim();
  if (!id || !String(d.title || '').trim()) return;
  rows.push(['decisions', id, { id, title: String(d.title).trim(), note: String(d.note || ''), due: /^\d{4}-\d{2}-\d{2}$/.test(d.due) ? d.due : null, memo: String(d.memo || ''), done: !!d.done }]);
});

const counts = rows.reduce((m, [c]) => ((m[c] = (m[c] || 0) + 1), m), {});
console.log('入れる件数（既にあるものは飛ばされる）:', counts);
if (flags.includes('--dry-run')) process.exit(0);

const sql = rows.map(([c, k, d]) =>
  `INSERT OR IGNORE INTO records (coll, key, data, u, s) VALUES (${q(c)}, ${q(k)}, ${q(JSON.stringify(d))}, ${now}, ${now});`).join('\n');
const tmp = join(tmpdir(), `seed-private-${process.pid}.sql`);
writeFileSync(tmp, sql, { mode: 0o600 });
try {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'shukatsu-dash', flags.includes('--remote') ? '--remote' : '--local', '--file', tmp],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CI: 'true' } });
  console.log('完了しました');
} finally {
  unlinkSync(tmp);
}
