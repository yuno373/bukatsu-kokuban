-- 他校アクセス遮断履歴（運営画面「使用量・遮断履歴」で表示）
CREATE TABLE IF NOT EXISTS cross_school_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER,
  actor_id INTEGER,
  actor_name TEXT,
  target_school_id INTEGER,
  kind TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  action_taken TEXT NOT NULL DEFAULT 'blocked',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_cross_blocks_created ON cross_school_blocks(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_cross_blocks_school ON cross_school_blocks(school_id, created_at DESC);
