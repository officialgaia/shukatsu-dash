// データ移行 v3：都庁の週ごとの項目を同期データ（tasks）へ移し、固定の ID を持たせる。
//   node scripts/migrate-v3.mjs --remote   … 本番（先にバックアップと seed-private.mjs を実行）
//   node scripts/migrate-v3.mjs --local    … 手元の確認用
//   --dry-run で件数だけ表示
//
// ・plan.json の weeks.tocho を初期値として入れる（すでにあるもの＝同じ ID は上書きしない）
// ・「決めること」の一覧から自動で出る項目（冬休みの型など）は、二重にならないよう入れない
// ・12月〜3月中旬の毎週に「今週の講義で扱ったテーマを、専門記述のテーマ一覧に追加する」を入れる
// ・今までのチェック（weekChecks の「週:側:番号」）を、同じ番号の項目に引き継ぐ（民間も含む）
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const flags = process.argv.slice(2);
const where = flags.includes('--remote') ? '--remote' : flags.includes('--local') ? '--local' : null;
if (!where) { console.error('使い方: node scripts/migrate-v3.mjs --remote|--local [--dry-run]'); process.exit(1); }
const here = dirname(fileURLToPath(import.meta.url));
const plan = JSON.parse(readFileSync(join(here, '../../web/data/plan.json'), 'utf8'));
const now = Date.now();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const d1 = (args) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'shukatsu-dash', where, ...args], { encoding: 'utf8', env: { ...process.env, CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });

// 決めることの一覧と同じ内容の都庁の項目（決めることの方から週ごとに自動で出す）
const COVERED_BY_DECISIONS = new Set([
  '2026-12-14|冬休みの型を決める',
  '2026-12-21|専門記述の答案集をどうするか決める',
  '2027-01-25|春休みの型を決める',
  '2027-02-22|判断の週(社会学を足すか)',
]);
const WEEKLY_THEME_TASK = '今週の講義で扱ったテーマを、専門記述のテーマ一覧に追加する';

const rows = [];
const weeks = [...plan.weeks, ...(plan.afterExam ? [{ ...plan.afterExam }] : [])];
for (const w of weeks) {
  let order = 0;
  (w.tocho || []).forEach((text, i) => {
    if (COVERED_BY_DECISIONS.has(`${w.start}|${text}`)) return;
    order += 1;
    rows.push({ id: `t-${w.start}-tocho-${i}`, week: w.start, side: 'tocho', text, order });
  });
  if (w.start >= '2026-11-30' && w.start <= '2027-03-15') {
    rows.push({ id: `t-${w.start}-tocho-theme`, week: w.start, side: 'tocho', text: WEEKLY_THEME_TASK, order: order + 1 });
  }
}

// 今までのチェック
const checks = JSON.parse(d1(['--json', '--command', "SELECT key, data FROM records WHERE coll = 'weekChecks'"]))[0].results
  .filter((r) => JSON.parse(r.data).v)
  .map((r) => { const [week, side, i] = r.key.split(':'); return `t-${week}-${side}-${i}`; });

console.log('都庁の項目:', rows.length, '／ 引き継ぐチェック:', checks.length);
if (flags.includes('--dry-run')) process.exit(0);

const sql = [
  ...rows.map((t) => `INSERT OR IGNORE INTO records (coll, key, data, u, s) VALUES ('tasks', ${q(t.id)}, ${q(JSON.stringify({ ...t, done: false }))}, ${now}, ${now});`),
  ...checks.map((id) => `UPDATE records SET data = json_set(data, '$.done', json('true')), u = ${now + 1}, s = ${now + 1} WHERE coll = 'tasks' AND key = ${q(id)};`),
  `INSERT INTO records (coll, key, data, u, s) VALUES ('meta', 'schema', '{"version":3}', ${now}, ${now}) ON CONFLICT (coll, key) DO UPDATE SET data = excluded.data, u = excluded.u, s = excluded.s;`,
].join('\n');
const tmp = join(tmpdir(), `migrate-v3-${process.pid}.sql`);
writeFileSync(tmp, sql);
try {
  d1(['--file', tmp]);
  console.log('完了しました');
} finally {
  unlinkSync(tmp);
}
