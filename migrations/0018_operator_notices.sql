-- 掲示板は運営管理者だけが投稿するお知らせ。school_id NULL = 全校向け
CREATE TABLE IF NOT EXISTS operator_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER,
  operator_id INTEGER,
  operator_name TEXT,
  title TEXT,
  content TEXT NOT NULL,
  is_important INTEGER DEFAULT 0,
  expires_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_operator_notices_school ON operator_notices(school_id, id DESC);
