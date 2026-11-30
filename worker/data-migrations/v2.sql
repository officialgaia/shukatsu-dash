-- データ移行 v2（1回だけ実行。何度実行しても同じ結果）
-- 計画を 11/30 開始に差し替えたので、なくなった 11/23 の週のチェックと、都庁の古いチェックを消す
DELETE FROM records WHERE coll = 'weekChecks' AND (key < '2026-11-30' OR key LIKE '%:tocho:%');
-- 同期データの形のバージョン
INSERT INTO records (coll, key, data, u, s)
VALUES ('meta', 'schema', '{"version":2}', CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000)
ON CONFLICT (coll, key) DO UPDATE SET data = excluded.data, u = excluded.u, s = excluded.s;
