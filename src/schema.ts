// 空のD1（新規アカウントへ移行した直後など）でもアプリがそのまま動くよう、
// 全テーブルを最終形で作成する初期化処理。
// 以前は migrations/ を手動適用したDBが前提で、ensureSchools は schools /
// operators / operator_sessions しか作らなかったため、空DBでは users 等が
// 無くログインも学校一覧の集計も失敗していた（2026-12-22 のアカウント移行で発生）。
// CREATE TABLE IF NOT EXISTS ＋ 不足列の ALTER（失敗無視）なので、
// 既存DBに対して実行してもデータには触れない。

const CREATE_TABLES: string[] = [
  `CREATE TABLE IF NOT EXISTS schools (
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
    suspended_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS operators (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS operator_sessions (
    id TEXT PRIMARY KEY,
    operator_id INTEGER NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS operator_push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER NOT NULL,
    endpoint TEXT UNIQUE NOT NULL,
    subscription TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS ops_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER,
    operator_name TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  // username / login_id の一意性は全体ではなく学校内（school.ts の部分UNIQUE
  // インデックスで担保）。ここで全体UNIQUEを付けると複数校で同一IDが使えなくなる。
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    username TEXT NOT NULL,
    login_id TEXT,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'student',
    roles_text TEXT,
    name TEXT,
    grade INTEGER,
    entrance_year INTEGER,
    class_num INTEGER,
    number INTEGER,
    club TEXT,
    committee TEXT,
    subject TEXT,
    is_homeroom INTEGER DEFAULT 0,
    homeroom_class INTEGER,
    homeroom_year INTEGER,
    avatar_url TEXT,
    bio TEXT,
    first_login INTEGER DEFAULT 1,
    must_change_password INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS user_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, role)
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS admin_settings (
    key TEXT,
    value TEXT NOT NULL DEFAULT '',
    school_id INTEGER DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    author_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    target TEXT,
    title TEXT,
    content TEXT NOT NULL,
    file_url TEXT,
    file_type TEXT,
    is_important INTEGER DEFAULT 0,
    expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS reactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER,
    message_id INTEGER,
    user_id INTEGER NOT NULL,
    emoji TEXT NOT NULL DEFAULT '👍',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS post_reads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(post_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS post_claims (
    post_id INTEGER,
    user_id INTEGER,
    school_id INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (post_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS message_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    name TEXT,
    type TEXT NOT NULL DEFAULT 'direct',
    created_by INTEGER NOT NULL,
    is_pinned INTEGER DEFAULT 0,
    is_archived INTEGER DEFAULT 0,
    deleted_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS thread_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    is_pinned INTEGER DEFAULT 0,
    hidden_at DATETIME,
    joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (thread_id) REFERENCES message_threads(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(thread_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    thread_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    file_url TEXT,
    file_type TEXT,
    is_deleted INTEGER DEFAULT 0,
    edited_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (thread_id) REFERENCES message_threads(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS message_reads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(message_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    asker_id INTEGER NOT NULL,
    target_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    answer TEXT,
    answered_at DATETIME,
    expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (asker_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS consultations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    student_id INTEGER NOT NULL,
    teacher_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    reply TEXT,
    replied_at DATETIME,
    status TEXT DEFAULT 'open',
    is_anonymous INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS registration_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    token TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL DEFAULT 'student',
    username TEXT,
    expires_at DATETIME NOT NULL,
    used INTEGER DEFAULT 0,
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id)
  )`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    scheduled_at DATETIME,
    sent INTEGER DEFAULT 0,
    is_read INTEGER DEFAULT 0,
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS notification_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    push_enabled INTEGER DEFAULT 1,
    disaster_enabled INTEGER DEFAULT 1,
    club_post_enabled INTEGER DEFAULT 1,
    committee_post_enabled INTEGER DEFAULT 1,
    school_notice_enabled INTEGER DEFAULT 1,
    message_enabled INTEGER DEFAULT 1,
    push_subscription TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS surveys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    title TEXT NOT NULL,
    description TEXT,
    created_by INTEGER NOT NULL,
    target TEXT DEFAULT 'all',
    target_value TEXT,
    post_id INTEGER,
    theme_color TEXT DEFAULT 'green',
    allow_edit INTEGER DEFAULT 0,
    is_anonymous INTEGER DEFAULT 0,
    thanks_message TEXT,
    expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS survey_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    survey_id INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    question_type TEXT DEFAULT 'single',
    options TEXT,
    order_num INTEGER DEFAULT 0,
    is_required INTEGER,
    help_text TEXT,
    section_title TEXT,
    show_if TEXT,
    scale_labels TEXT,
    FOREIGN KEY (survey_id) REFERENCES surveys(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS survey_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    survey_id INTEGER NOT NULL,
    question_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME,
    FOREIGN KEY (survey_id) REFERENCES surveys(id) ON DELETE CASCADE,
    FOREIGN KEY (question_id) REFERENCES survey_questions(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS pe_checklist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    name TEXT NOT NULL,
    total_count INTEGER DEFAULT 1,
    checked INTEGER DEFAULT 0,
    last_checked_by INTEGER,
    last_checked_at DATETIME,
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id)
  )`,
  `CREATE TABLE IF NOT EXISTS pe_rentals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    item_id INTEGER NOT NULL,
    borrower_name TEXT NOT NULL,
    borrower_user_id INTEGER,
    count INTEGER DEFAULT 1,
    notes TEXT,
    borrowed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    returned_at DATETIME,
    FOREIGN KEY (item_id) REFERENCES pe_checklist_items(id) ON DELETE CASCADE,
    FOREIGN KEY (borrower_user_id) REFERENCES users(id)
  )`,
  `CREATE TABLE IF NOT EXISTS pe_checklist_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    checked INTEGER DEFAULT 1,
    checked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (item_id) REFERENCES pe_checklist_items(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    user_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    r2_key TEXT NOT NULL,
    post_id INTEGER,
    message_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS profile_edit_permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    user_id INTEGER NOT NULL,
    granted_by INTEGER NOT NULL,
    expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (granted_by) REFERENCES users(id)
  )`,
  `CREATE TABLE IF NOT EXISTS profile_change_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    user_id INTEGER NOT NULL,
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by INTEGER,
    reviewed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS profile_change_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    changed_by INTEGER NOT NULL,
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (changed_by) REFERENCES users(id)
  )`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    actor_id INTEGER,
    actor_name TEXT,
    action TEXT NOT NULL,
    target TEXT,
    target_name TEXT,
    detail TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS diagnostic_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_date TEXT NOT NULL,
    trigger_type TEXT NOT NULL DEFAULT 'auto',
    status TEXT NOT NULL DEFAULT 'ok',
    summary_json TEXT NOT NULL DEFAULT '{}',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS school_backups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER NOT NULL,
    run_date TEXT,
    trigger_type TEXT NOT NULL DEFAULT 'manual',
    r2_key TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    counts_json TEXT NOT NULL DEFAULT '{}',
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS cross_school_blocks (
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
  )`,
  `CREATE TABLE IF NOT EXISTS d1_usage_daily (
    date TEXT PRIMARY KEY,
    rows_read INTEGER NOT NULL DEFAULT 0,
    rows_written INTEGER NOT NULL DEFAULT 0,
    queries INTEGER NOT NULL DEFAULT 0
  )`,
]

// 既存DB（旧マイグレーション途中・ルート側ensureで部分作成された表）への不足列追加。
// 既にある列はエラーになるので全て失敗無視。
const ADD_COLUMNS: string[] = [
  'ALTER TABLE schools ADD COLUMN suspended_at DATETIME',
  'ALTER TABLE users ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE users ADD COLUMN login_id TEXT',
  'ALTER TABLE users ADD COLUMN roles_text TEXT',
  'ALTER TABLE users ADD COLUMN homeroom_year INTEGER',
  'ALTER TABLE users ADD COLUMN entrance_year INTEGER',
  'ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0',
  'ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1',
  'ALTER TABLE posts ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE posts ADD COLUMN is_important INTEGER DEFAULT 0',
  'ALTER TABLE message_threads ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE message_threads ADD COLUMN is_pinned INTEGER DEFAULT 0',
  'ALTER TABLE message_threads ADD COLUMN is_archived INTEGER DEFAULT 0',
  'ALTER TABLE message_threads ADD COLUMN deleted_at DATETIME',
  'ALTER TABLE thread_members ADD COLUMN is_pinned INTEGER DEFAULT 0',
  'ALTER TABLE thread_members ADD COLUMN hidden_at DATETIME',
  'ALTER TABLE messages ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE messages ADD COLUMN is_deleted INTEGER DEFAULT 0',
  'ALTER TABLE messages ADD COLUMN edited_at DATETIME',
  'ALTER TABLE questions ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE consultations ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE consultations ADD COLUMN is_anonymous INTEGER DEFAULT 0',
  'ALTER TABLE registration_tokens ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE notifications ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE notifications ADD COLUMN is_read INTEGER DEFAULT 0',
  'ALTER TABLE notification_settings ADD COLUMN updated_at DATETIME',
  'ALTER TABLE surveys ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE surveys ADD COLUMN post_id INTEGER',
  'ALTER TABLE surveys ADD COLUMN theme_color TEXT DEFAULT \'green\'',
  'ALTER TABLE surveys ADD COLUMN allow_edit INTEGER DEFAULT 0',
  'ALTER TABLE surveys ADD COLUMN is_anonymous INTEGER DEFAULT 0',
  'ALTER TABLE surveys ADD COLUMN thanks_message TEXT',
  'ALTER TABLE survey_questions ADD COLUMN is_required INTEGER',
  'ALTER TABLE survey_questions ADD COLUMN help_text TEXT',
  'ALTER TABLE survey_questions ADD COLUMN section_title TEXT',
  'ALTER TABLE survey_questions ADD COLUMN show_if TEXT',
  'ALTER TABLE survey_questions ADD COLUMN scale_labels TEXT',
  'ALTER TABLE survey_answers ADD COLUMN answer TEXT DEFAULT \'\'',
  'ALTER TABLE survey_answers ADD COLUMN updated_at DATETIME',
  'ALTER TABLE pe_checklist_items ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE pe_checklist_items ADD COLUMN last_checked_by INTEGER',
  'ALTER TABLE pe_checklist_items ADD COLUMN last_checked_at DATETIME',
  'ALTER TABLE pe_rentals ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE pe_rentals ADD COLUMN notes TEXT',
  'ALTER TABLE files ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE profile_edit_permissions ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE profile_change_requests ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE post_claims ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE audit_logs ADD COLUMN school_id INTEGER DEFAULT 1',
  'ALTER TABLE audit_logs ADD COLUMN actor_name TEXT',
  'ALTER TABLE audit_logs ADD COLUMN target_name TEXT',
  'ALTER TABLE admin_settings ADD COLUMN school_id INTEGER DEFAULT 1',
]

const INDEXES: string[] = [
  'CREATE INDEX IF NOT EXISTS idx_posts_category ON posts(category)',
  'CREATE INDEX IF NOT EXISTS idx_posts_target ON posts(target)',
  'CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id)',
  'CREATE INDEX IF NOT EXISTS idx_thread_members_user ON thread_members(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_questions_target ON questions(target_id)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_pe_checklist_logs_item ON pe_checklist_logs(item_id)',
  'CREATE INDEX IF NOT EXISTS idx_diag_runs_date ON diagnostic_runs(run_date DESC, id DESC)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_diag_runs_auto_date ON diagnostic_runs(run_date) WHERE trigger_type = \'auto\'',
  'CREATE INDEX IF NOT EXISTS idx_school_backups_school ON school_backups(school_id, id DESC)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_school_backups_auto ON school_backups(school_id, run_date) WHERE trigger_type = \'auto\'',
  'CREATE INDEX IF NOT EXISTS idx_cross_blocks_created ON cross_school_blocks(created_at DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_cross_blocks_school ON cross_school_blocks(school_id, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS operator_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER NOT NULL,
    sender_type TEXT NOT NULL,
    sender_user_id INTEGER,
    sender_name TEXT,
    body TEXT NOT NULL,
    is_read_by_school INTEGER DEFAULT 0,
    is_read_by_operator INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  'CREATE INDEX IF NOT EXISTS idx_operator_messages_school ON operator_messages(school_id, id DESC)',
  `CREATE TABLE IF NOT EXISTS opinion_box_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    sender_type TEXT NOT NULL,
    sender_name TEXT,
    body TEXT NOT NULL,
    is_read_by_user INTEGER DEFAULT 0,
    is_read_by_operator INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  'CREATE INDEX IF NOT EXISTS idx_opinion_box_school_user ON opinion_box_messages(school_id, user_id, id DESC)',
  `CREATE TABLE IF NOT EXISTS operator_notices (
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
  )`,
  'CREATE INDEX IF NOT EXISTS idx_operator_notices_school ON operator_notices(school_id, id DESC)',
]

// スキーマ版数。テーブル・列・インデックスを変更したら必ず上げる。
// 版数が一致するDBでは初期化を1クエリでスキップする（従来は起動のたびに
// 約100回の直列HTTPS往復が走り、初回ログインが数十秒かかっていた）。
export const SCHEMA_VERSION = '2026-12-22-5'

export async function getSchemaVersion(db: any): Promise<string | null> {
  try {
    const row = await db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").first<any>()
    return row?.value || null
  } catch { return null }
}

export async function setSchemaVersion(db: any): Promise<void> {
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run()
    await db.prepare(`INSERT INTO schema_meta (key, value) VALUES ('schema_version', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(SCHEMA_VERSION).run()
  } catch (e) { console.error('[schema] version save failed', e) }
}

// 全テーブル作成＋不足列追加。ensureSchoolsOnce の先頭で1回だけ呼ばれる。
// バッチ（1リクエスト＝1トランザクション）で送るので往復は数回で済む。
export async function ensureSchema(db: any): Promise<void> {
  const runBatch = async (statements: string[]) => {
    if (!statements.length) return
    if (typeof db.batch === 'function') { await db.batch(statements); return }
    for (const sql of statements) await db.prepare(sql).run()
  }
  try { await runBatch(CREATE_TABLES) } catch (e) {
    // バッチ全体が失敗したら個別実行に落として、作れるものは作る
    console.error('[schema] batch create failed, falling back', e)
    for (const sql of CREATE_TABLES) {
      try { await db.prepare(sql).run() } catch (e2) { console.error('[schema] create failed:', sql.slice(0, 80), e2) }
    }
  }
  // 不足列だけを1クエリで洗い出してからALTERする（既存列へのALTERは
  // バッチだと全体がロールバックされるため、事前に絞る）
  try {
    const cols = await db.prepare(
      `SELECT m.name AS tbl, p.name AS col FROM sqlite_master m
       JOIN pragma_table_info(m.name) p WHERE m.type = 'table'`
    ).all<any>()
    const have = new Set((cols.results || []).map((r: any) => `${r.tbl}.${r.col}`))
    const needed = ADD_COLUMNS.filter((sql) => {
      const m = sql.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+)/)
      return m && !have.has(`${m[1]}.${m[2]}`)
    })
    if (needed.length) {
      try { await runBatch(needed) } catch {
        for (const sql of needed) { try { await db.prepare(sql).run() } catch {} }
      }
    }
  } catch {
    for (const sql of ADD_COLUMNS) { try { await db.prepare(sql).run() } catch {} }
  }
  try { await runBatch(INDEXES) } catch {
    for (const sql of INDEXES) { try { await db.prepare(sql).run() } catch {} }
  }
}
