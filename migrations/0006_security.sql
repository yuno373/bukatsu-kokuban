-- セキュリティ強化: 監査ログ、スレッドのピン留め・非表示を個人ごとにする
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE thread_members ADD COLUMN is_pinned INTEGER DEFAULT 0;
ALTER TABLE thread_members ADD COLUMN hidden_at DATETIME;
