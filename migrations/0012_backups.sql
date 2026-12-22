-- 学校ごとのバックアップ（毎日朝6時に自動保存、直近7世代をR2に保持）
-- 実体はR2の backups/<学校コード>/ 配下。取得は管理者・副管理者／運営のみ。
-- アプリ起動時（src/backup.ts ensureBackupsTable）にも自動で作成されるため、
-- このファイルの手動実行は必須ではない。
CREATE TABLE IF NOT EXISTS school_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL,
  run_date TEXT,
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  counts_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_school_backups_school ON school_backups(school_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_school_backups_auto
  ON school_backups(school_id, run_date) WHERE trigger_type = 'auto';
