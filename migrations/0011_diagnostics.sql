-- 全自動システム診断（毎日朝6時）の結果保存と、運営管理者への異常プッシュ通知登録
CREATE TABLE IF NOT EXISTS diagnostic_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_date TEXT NOT NULL,
  trigger_type TEXT NOT NULL DEFAULT 'auto',
  status TEXT NOT NULL DEFAULT 'ok',
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_diag_runs_date ON diagnostic_runs(run_date DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_diag_runs_auto_date
  ON diagnostic_runs(run_date) WHERE trigger_type = 'auto';

CREATE TABLE IF NOT EXISTS operator_push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_id INTEGER NOT NULL,
  endpoint TEXT UNIQUE NOT NULL,
  subscription TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
