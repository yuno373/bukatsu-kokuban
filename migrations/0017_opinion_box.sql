CREATE TABLE IF NOT EXISTS opinion_box_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  sender_type TEXT NOT NULL,
  sender_name TEXT,
  body TEXT NOT NULL,
  is_read_by_user INTEGER DEFAULT 0,
  is_read_by_operator INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_opinion_box_school_user ON opinion_box_messages(school_id, user_id, id DESC);
