-- 複数校対応: schools / operators テーブルと各テーブルへの school_id 追加
-- アプリ起動時（src/school.ts ensureSchools）にも自動で同じ移行が行われるため、
-- このファイルの手動実行は必須ではない。既存データは既定校 id=1（上中）に紐付く。
-- 注意: users.username / login_id の全体UNIQUE解除（テーブル再構築）はアプリ側でのみ行う。

CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  clubs_json TEXT,
  committees_json TEXT,
  latitude REAL,
  longitude REAL,
  jma_pref_code TEXT,
  jma_area_code TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS operators (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS operator_sessions (
  id TEXT PRIMARY KEY,
  operator_id INTEGER NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ops_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_id INTEGER,
  operator_name TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO schools (id, code, name, status, latitude, longitude, jma_pref_code, jma_area_code)
VALUES (1, 'jochu', '上中', 'active', 35.8397, 139.3912, '110000', '110010');

ALTER TABLE users ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE posts ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE message_threads ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE messages ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE questions ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE consultations ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE registration_tokens ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE notifications ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE surveys ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE pe_checklist_items ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE pe_rentals ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE files ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE audit_logs ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE admin_settings ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE profile_change_requests ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE profile_edit_permissions ADD COLUMN school_id INTEGER DEFAULT 1;
ALTER TABLE post_claims ADD COLUMN school_id INTEGER DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_users_school_username ON users(school_id, username);
CREATE INDEX IF NOT EXISTS idx_users_school_login ON users(school_id, login_id);
CREATE INDEX IF NOT EXISTS idx_posts_school_cat_target ON posts(school_id, category, target, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_school ON message_threads(school_id);
CREATE INDEX IF NOT EXISTS idx_surveys_school ON surveys(school_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_files_school_r2key ON files(school_id, r2_key);
CREATE INDEX IF NOT EXISTS idx_audit_school ON audit_logs(school_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_settings_school_key ON admin_settings(school_id, key);
