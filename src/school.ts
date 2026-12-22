// 複数校対応の基盤: schoolsテーブル、既存データの1校目への紐付け、学校設定の取得
// 既存データはすべて既定校（id=1, code='jochu'）に属するものとして自動移行する。
import { cached, cacheInvalidate } from './cache'
import { ensureSchema, getSchemaVersion, setSchemaVersion, SCHEMA_VERSION } from './schema'

export const DEFAULT_SCHOOL_ID = 1
export const DEFAULT_SCHOOL_CODE = 'jochu'

export const DEFAULT_CLUBS = ['サッカー部', '男子バスケ部', '女子バスケ部', '卓球部', '陸上部', '野球部', 'バレーボール部', '男子テニス部', '女子テニス部', '茶道部', '美術部', '吹奏楽部']
export const DEFAULT_COMMITTEES = ['生徒会', '整備委員会', '生活委員会', '保健委員会', '図書委員会', '給食委員会', '放送委員会', '体育委員会', '合唱委員会', '中央委員会', '部活動委員会', '1学年委員会', '2学年委員会', '3学年委員会']

// school_id を持つテーブル（子テーブルは親の学校チェックで遮断する）
const SCHOOL_TABLES = [
  'users', 'posts', 'message_threads', 'messages', 'questions', 'consultations',
  'registration_tokens', 'notifications', 'surveys', 'pe_checklist_items', 'pe_rentals',
  'files', 'audit_logs', 'admin_settings', 'profile_change_requests', 'profile_edit_permissions',
  'post_claims',
]

export function parseStringList(v: any, fallback: string[]): string[] {
  try {
    const arr = typeof v === 'string' ? JSON.parse(v) : v
    if (Array.isArray(arr)) {
      const list = arr.map((s: any) => String(s).trim()).filter(Boolean).slice(0, 100)
      if (list.length) return list
    }
  } catch {}
  return fallback
}

export function schoolToPublic(row: any): any {
  if (!row) return null
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status || 'active',
    suspended_at: row.suspended_at || null,
    clubs: parseStringList(row.clubs_json, DEFAULT_CLUBS),
    committees: parseStringList(row.committees_json, DEFAULT_COMMITTEES),
    latitude: row.latitude ?? null,
    longitude: row.longitude ?? null,
    jma_pref_code: row.jma_pref_code || '110000',
    jma_area_code: row.jma_area_code || '110010',
  }
}

let _ensurePromise: Promise<void> | null = null
let _ensureFailAt = 0
let _ensureFailErr: any = null
export function ensureSchools(db: any): Promise<void> {
  if (!db) return Promise.resolve()
  if (!_ensurePromise) {
    // 失敗直後は15秒間再試行しない。障害中に全APIが初期化を最初から
    // 直列再実行して全体を極端に遅くするのを防ぐ（上限エラーは即返す）。
    if (_ensureFailErr && Date.now() - _ensureFailAt < 15_000) {
      return Promise.reject(_ensureFailErr)
    }
    _ensurePromise = ensureSchoolsOnce(db)
      .then(() => { _ensureFailErr = null })
      .catch((e) => { _ensurePromise = null; _ensureFailAt = Date.now(); _ensureFailErr = e; throw e })
  }
  return _ensurePromise
}

async function tableColumns(db: any, table: string): Promise<string[] | null> {
  try {
    const r = await db.prepare(`PRAGMA table_info(${table})`).all<any>()
    if (!r.results?.length) return null
    return r.results.map((c: any) => c.name)
  } catch { return null }
}

// テーブル再構築（users / admin_settings）が途中で止まった残骸を回収する。
// 再構築は「tmp作成 → コピー → 本体DROP → tmpをリネーム」の順なので、
// 中断位置によって残る状態は次の2つだけ:
//  - 本体とtmpが両方ある（DROP前で中断）: 本体が正。tmpはコピーの残骸なので落としてやり直す。
//    本体は中断後も生きていた表なので、tmp側にしか無い行は存在しない
//    （本体から消えた行をtmpから復活させないためにもマージはしない）。
//  - tmpだけある（DROP後・リネーム前で中断）: tmpが唯一のデータ。リネームして本体に戻す。
// これをしないと次回起動時に CREATE TABLE users_new が
// "table users_new already exists" で衝突し続け、ensure全体が毎回失敗する。
async function tableExists(db: any, table: string): Promise<boolean> {
  const row = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?"
  ).bind(table).first<any>()
  return !!row
}

async function recoverRebuildLeftover(db: any, table: string, tmp: string) {
  if (!(await tableExists(db, tmp))) return
  if (await tableExists(db, table)) {
    console.error(`[school] ${tmp} の残骸を破棄して再構築をやり直します（${table} が正）`)
    await db.prepare(`DROP TABLE ${tmp}`).run()
  } else {
    console.error(`[school] ${table} が無く ${tmp} だけ残っているため、${tmp} を ${table} に戻します`)
    await db.prepare(`ALTER TABLE ${tmp} RENAME TO ${table}`).run()
  }
}

async function ensureSchoolsOnce(db: any) {
  // スキーマ版数が一致すれば初期化済み。1クエリで抜ける
  // （従来は起床のたびに約70回の直列クエリが走っていた）。
  if ((await getSchemaVersion(db)) === SCHEMA_VERSION) return
  // 空DB（新規アカウント移行直後など）でも全テーブルが揃うよう最初に作成する。
  // これが無いと users 等が無くログイン・学校一覧集計が全て失敗する。
  const userColsPreSchema = await tableColumns(db, 'users')
  await ensureSchema(db)
  // must_change_password 列が今回初めて追加された既存DBでは、未セットアップ
  // (first_login=1)のユーザーへ一度だけ強制変更フラグを立てる。
  if (userColsPreSchema && !userColsPreSchema.includes('must_change_password')) {
    await db.prepare('UPDATE users SET must_change_password = 1 WHERE first_login = 1').run().catch(() => {})
  }
  // school_id追加などの後続処理より前に回収する（戻した表にも後続処理が効くように）
  await recoverRebuildLeftover(db, 'users', 'users_new')
  await recoverRebuildLeftover(db, 'admin_settings', 'admin_settings_new')
  await db.prepare(`CREATE TABLE IF NOT EXISTS schools (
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
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS operators (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS operator_sessions (
    id TEXT PRIMARY KEY,
    operator_id INTEGER NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run()
  // 既定校（既存データの受け皿）。id=1固定で入れる
  await db.prepare(
    `INSERT OR IGNORE INTO schools (id, code, name, status, clubs_json, committees_json, latitude, longitude, jma_pref_code, jma_area_code)
     VALUES (1, ?, '上中', 'active', ?, ?, 35.8397, 139.3912, '110000', '110010')`
  ).bind(DEFAULT_SCHOOL_CODE, JSON.stringify(DEFAULT_CLUBS), JSON.stringify(DEFAULT_COMMITTEES)).run()

  for (const table of SCHOOL_TABLES) {
    const cols = await tableColumns(db, table)
    if (!cols) continue // テーブル自体が無い場合は各ルートのensureがschool_id付きで作る
    if (!cols.includes('school_id')) {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN school_id INTEGER DEFAULT 1`).run().catch(() => {})
    }
    await db.prepare(`UPDATE ${table} SET school_id = 1 WHERE school_id IS NULL`).run().catch(() => {})
  }

  // 解約（停止）から15日後のデータ削除用に停止日時を保持する
  const schoolCols = await tableColumns(db, 'schools')
  if (schoolCols && !schoolCols.includes('suspended_at')) {
    await db.prepare('ALTER TABLE schools ADD COLUMN suspended_at DATETIME').run().catch(() => {})
  }
  // must_change_password 列の追加と初期フラグ設定は冒頭の ensureSchema 前後で行う
  // この機能より前から停止中だった学校は、最終更新日時を停止日時として扱う
  await db.prepare(`UPDATE schools SET suspended_at = updated_at
    WHERE status = 'suspended' AND suspended_at IS NULL`).run().catch(() => {})

  // 通知の既読列（旧DBに無い場合がある）
  const notifCols = await tableColumns(db, 'notifications')
  if (notifCols && !notifCols.includes('is_read')) {
    await db.prepare('ALTER TABLE notifications ADD COLUMN is_read INTEGER DEFAULT 0').run().catch(() => {})
  }

  await rebuildUsersIfGlobalUnique(db)

  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_users_school_username ON users(school_id, username)',
    'CREATE INDEX IF NOT EXISTS idx_users_school_login ON users(school_id, login_id)',
    'CREATE INDEX IF NOT EXISTS idx_users_school_name ON users(school_id, name)',
    'CREATE INDEX IF NOT EXISTS idx_posts_school_cat_target ON posts(school_id, category, target, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_threads_school ON message_threads(school_id)',
    'CREATE INDEX IF NOT EXISTS idx_questions_school_target ON questions(school_id, target_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_consult_school_teacher ON consultations(school_id, teacher_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_consult_school_student ON consultations(school_id, student_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_surveys_school ON surveys(school_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_files_school_r2key ON files(school_id, r2_key)',
    'CREATE INDEX IF NOT EXISTS idx_audit_school ON audit_logs(school_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_admin_settings_school_key ON admin_settings(school_id, key)',
    'CREATE INDEX IF NOT EXISTS idx_notifications_school_user ON notifications(school_id, user_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_pe_items_school ON pe_checklist_items(school_id)',
    'CREATE INDEX IF NOT EXISTS idx_tokens_school ON registration_tokens(school_id)',
  ]
  if (typeof db.batch === 'function') {
    await db.batch(indexes).catch(async () => {
      for (const sql of indexes) await db.prepare(sql).run().catch(() => {})
    })
  } else {
    for (const sql of indexes) await db.prepare(sql).run().catch(() => {})
  }
  // 学校内でのログインID一意性（同一IDは学校が違えば可、同じ学校内では重複不可）。
  // 既に重複データがある場合は作成に失敗するが、アプリ側チェックで新規重複は防ぐ。
  const userCols = await tableColumns(db, 'users')
  if (userCols?.includes('username')) await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_school_username_uniq
    ON users(school_id, username) WHERE username IS NOT NULL AND username != ''`).run()
    .catch((e: any) => console.error('[school] username unique index failed (duplicates?)', e))
  if (userCols?.includes('login_id')) await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_school_login_uniq
    ON users(school_id, login_id) WHERE login_id IS NOT NULL AND login_id != ''`).run()
    .catch((e: any) => console.error('[school] login_id unique index failed (duplicates?)', e))
  await rebuildAdminSettingsIfLegacy(db)
  // 旧再構築が残骸へ二重INSERTした等で (school_id, key) が重複していると
  // UNIQUEインデックスが作れないため、最新行だけ残して掃除する
  const settingsCols = await tableColumns(db, 'admin_settings')
  if (settingsCols?.includes('school_id') && settingsCols.includes('key')) {
    await db.prepare(`DELETE FROM admin_settings WHERE rowid NOT IN
      (SELECT MAX(rowid) FROM admin_settings GROUP BY school_id, key)`).run().catch(() => {})
  }
  await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_settings_school_key_uniq
    ON admin_settings(school_id, key)`).run().catch(() => {})
  // ここまで来たら初期化完了として版数を記録し、次回起動は1クエリで抜ける
  await setSchemaVersion(db)
}

// ---- FK参照元を含めたテーブル再構築 ----
// 本番D1はFK強制が常時ONで、PRAGMA foreign_keys=OFF は無視される（単発クエリでは
// 接続も分かれる）。そのため「新テーブル作成→コピー→旧DROP→リネーム」を単体でやると、
// 旧DROPの暗黙DELETEで ON DELETE CASCADE の子行が消え、NO ACTION の子があると
// FOREIGN KEY constraint failed で落ちる（本番で実際に発生）。
// defer_foreign_keys もCASCADE削除は止められず、DROPで増えた遅延違反は
// 同名テーブルを作り直してもコミット時に失敗する。
//
// そこで、対象テーブルをFK参照するテーブル（さらにそれを参照するテーブルまで）を
// まとめて再構築する:
//  1. 全テーブルの新版を作る（FKの参照先も新版を指すよう定義を書き換える）
//  2. 親→子の順にデータをコピーする
//  3. 旧テーブルを子→親の順にDROPする（参照元が先に消えるのでCASCADEも違反も起きない）
//  4. 新版を元の名前にリネームする（子テーブルのFK参照も自動で元の名前に戻る）
//  5. 旧テーブルに付いていたインデックスを作り直す
// 全体を1バッチ（D1では1リクエスト＝1トランザクション）で実行するので、
// 途中失敗時は全体がロールバックされ、旧データがそのまま残る。

function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`
}
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// CREATE TABLE文のテーブル名を差し替え、FK参照先のうち renameMap にあるものを書き換える
function transformCreateTable(sql: string, newName: string, renameMap: Map<string, string>): string {
  let out = sql.replace(
    /^(\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)/i,
    `$1${quoteIdent(newName)}`
  )
  for (const [from, to] of renameMap) {
    const re = new RegExp(
      `(\\bREFERENCES\\s+)("[^"]+"|\`[^\`]+\`|\\[[^\\]]+\\]|${escapeRegExp(from)})(?=[\\s(]|$)`,
      'gi'
    )
    out = out.replace(re, (m, pre, nameToken) => {
      const bare = nameToken.replace(/^["'`[]|["'`\]]$/g, '')
      return bare === from ? `${pre}${quoteIdent(to)}` : m
    })
  }
  return out
}

// 引用符付き文字列の外にあるキーワードだけを消す（DEFAULT 'unique' 等を壊さない）
function removeKeywordOutsideQuotes(segment: string, keyword: string): string {
  let out = ''
  let i = 0
  while (i < segment.length) {
    const ch = segment[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < segment.length) {
        if (segment[j] === ch) {
          if (segment[j + 1] === ch) { j += 2; continue }
          break
        }
        j++
      }
      out += segment.slice(i, Math.min(j + 1, segment.length))
      i = j + 1
    } else {
      const rest = segment.slice(i)
      const m = rest.match(new RegExp(`^\\s+${keyword}\\b`, 'i'))
      if (m) { i += m[0].length } else { out += ch; i++ }
    }
  }
  return out
}

// users定義から username / login_id 単独のUNIQUEだけを外す（列制約・テーブル制約の両方）
function stripLoginUnique(sql: string): string {
  const open = sql.indexOf('(')
  const close = sql.lastIndexOf(')')
  if (open < 0 || close <= open) return sql
  const head = sql.slice(0, open + 1)
  const body = sql.slice(open + 1, close)
  const tail = sql.slice(close)
  // トップレベルのカンマで列定義・制約に分割する
  const segments: string[] = []
  let depth = 0, inQuote = '', start = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (inQuote) {
      if (ch === inQuote) {
        if (body[i + 1] === ch) i++
        else inQuote = ''
      }
    } else if (ch === "'" || ch === '"' || ch === '`') inQuote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ',' && depth === 0) { segments.push(body.slice(start, i)); start = i + 1 }
  }
  segments.push(body.slice(start))
  const kept = segments.filter((seg) => {
    // テーブル制約 UNIQUE(username) / CONSTRAINT x UNIQUE(login_id) は落とす
    return !/^\s*(CONSTRAINT\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s+)?UNIQUE\s*\(\s*["'`[]?(username|login_id)["'`\]]?\s*\)\s*$/i.test(seg)
  }).map((seg) => {
    const m = seg.match(/^\s*("[^"]+"|`[^`]+`|\[[^\]]+\]|username|login_id)(?=[\s(]|$)/i)
    if (!m) return seg
    const bare = m[1].replace(/^["'`[]|["'`\]]$/g, '').toLowerCase()
    if (bare !== 'username' && bare !== 'login_id') return seg
    return removeKeywordOutsideQuotes(seg, 'UNIQUE')
  })
  return head + kept.join(',') + tail
}

async function copyableColumns(db: any, table: string): Promise<string[]> {
  // 生成列（hidden 2/3）はINSERTできないので除く
  try {
    const r = await db.prepare(`PRAGMA table_xinfo(${quoteIdent(table)})`).all<any>()
    if (r.results?.length) return r.results.filter((c: any) => !c.hidden).map((c: any) => c.name)
  } catch {}
  return (await tableColumns(db, table)) || []
}

// root テーブルを newRootSql（root_new という名前で作る定義）へ再構築する。
// FKで root を参照するテーブル群も一緒に移す。copyRootSql 省略時は全列コピー。
async function rebuildTableWithDependents(
  db: any, root: string, newRootSql: string, copyRootSql?: string,
  skipIndexNames?: Set<string>
) {
  const rootTmp = `${root}_new`
  const tableRows = (await db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL"
  ).all<any>()).results || []
  const sqlByName = new Map<string, string>(tableRows.map((r: any) => [r.name, r.sql]))
  if (!sqlByName.has(root)) throw new Error(`${root} table not found`)

  // FK参照グラフ（親 -> 子）。on_delete の種類によらず全参照を対象にする
  const childrenOf = new Map<string, string[]>()
  for (const { name } of tableRows) {
    let fks: any[] = []
    try { fks = (await db.prepare(`PRAGMA foreign_key_list(${quoteIdent(name)})`).all<any>()).results || [] } catch {}
    for (const fk of fks) {
      if (!sqlByName.has(fk.table)) continue
      if (!childrenOf.has(fk.table)) childrenOf.set(fk.table, [])
      if (!childrenOf.get(fk.table)!.includes(name)) childrenOf.get(fk.table)!.push(name)
    }
  }
  // root から辿れる参照元すべて（root自身への自己参照は除く）
  const closure = new Set<string>([root])
  const queue = [root]
  while (queue.length) {
    const cur = queue.shift()!
    for (const child of childrenOf.get(cur) || []) {
      if (!closure.has(child)) { closure.add(child); queue.push(child) }
    }
  }
  // 親→子の順（コピー順）。循環がある場合は残りを後ろに付ける（deferで吸収）
  const order: string[] = []
  const placed = new Set<string>()
  let progressed = true
  while (order.length < closure.size && progressed) {
    progressed = false
    for (const t of closure) {
      if (placed.has(t)) continue
      const parents = tableRows
        .filter((r: any) => closure.has(r.name))
        .filter((r: any) => (childrenOf.get(r.name) || []).includes(t))
        .map((r: any) => r.name)
        .filter((p: string) => p !== t)
      if (parents.every((p: string) => placed.has(p))) {
        placed.add(t); order.push(t); progressed = true
      }
    }
  }
  for (const t of closure) if (!placed.has(t)) order.push(t)

  const tmpOf = (t: string) => (t === root ? rootTmp : `${t}_rebuild_new`)
  const renameMap = new Map<string, string>(order.map((t) => [t, tmpOf(t)]))

  const statements: string[] = ['PRAGMA defer_foreign_keys=ON']
  for (const t of order) statements.push(`DROP TABLE IF EXISTS ${quoteIdent(tmpOf(t))}`)
  for (const t of order) {
    statements.push(t === root ? newRootSql : transformCreateTable(sqlByName.get(t)!, tmpOf(t), renameMap))
  }
  for (const t of order) {
    if (t === root && copyRootSql) { statements.push(copyRootSql); continue }
    const cols = await copyableColumns(db, t)
    if (!cols.length) throw new Error(`${t} columns not found`)
    const list = cols.map(quoteIdent).join(', ')
    statements.push(`INSERT INTO ${quoteIdent(tmpOf(t))} (${list}) SELECT ${list} FROM ${quoteIdent(t)}`)
  }
  for (const t of [...order].reverse()) statements.push(`DROP TABLE ${quoteIdent(t)}`)
  for (const t of order) statements.push(`ALTER TABLE ${quoteIdent(tmpOf(t))} RENAME TO ${quoteIdent(t)}`)
  // 旧テーブルに付いていたインデックスを作り直す（自動インデックスは制約側で再生成される）
  const indexRows = (await db.prepare(
    "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
  ).all<any>()).results || []
  for (const idx of indexRows) {
    if (!closure.has(idx.tbl_name)) continue
    if (skipIndexNames?.has(idx.name)) continue
    statements.push(idx.sql)
  }

  if (typeof db.batch === 'function') await db.batch(statements)
  else for (const sql of statements) await db.prepare(sql).run()

  const violations = (await db.prepare('PRAGMA foreign_key_check').all<any>().catch(() => ({ results: [] }))).results || []
  if (violations.length) {
    console.error(`[school] ${root} rebuild done but foreign_key_check has ${violations.length} rows`, violations.slice(0, 5))
  }
}

// 旧admin_settings（key単独PK）だと学校2の設定が保存できないため再構築する
async function rebuildAdminSettingsIfLegacy(db: any) {
  try {
    await recoverRebuildLeftover(db, 'admin_settings', 'admin_settings_new')
    const info = await db.prepare('PRAGMA table_info(admin_settings)').all<any>()
    if (!info.results?.length) return
    const pkCols = info.results.filter((c: any) => c.pk).map((c: any) => c.name)
    const hasSchool = info.results.some((c: any) => c.name === 'school_id')
    if (!(pkCols.length === 1 && pkCols[0] === 'key')) return
    await rebuildTableWithDependents(db, 'admin_settings',
      `CREATE TABLE admin_settings_new (
        key TEXT, value TEXT NOT NULL DEFAULT '', school_id INTEGER DEFAULT 1,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`,
      `INSERT INTO admin_settings_new (key, value, school_id, updated_at)
        SELECT key, value, ${hasSchool ? 'COALESCE(school_id, 1)' : '1'}, updated_at FROM admin_settings`)
  } catch (e: any) {
    if (e?.code === 'd1_limit') throw e
    console.error('[school] admin_settings rebuild failed', e)
    // DROP後・リネーム前で失敗した場合はその場で戻す（次回起動を待たない）
    await recoverRebuildLeftover(db, 'admin_settings', 'admin_settings_new').catch(() => {})
  }
}

// users に username / login_id「単独」の全体UNIQUEがあるか判定する。
// テーブル定義の書き方は環境でまちまち（username TEXT NOT NULL UNIQUE、
// テーブル制約 UNIQUE(username)、別途 CREATE UNIQUE INDEX、引用符付き列名など）で、
// 定義SQLへの正規表現では取りこぼす（本番で実際に素通りして学校作成が
// UNIQUE constraint failed: users.username で落ちた）。
// そのため PRAGMA index_list / index_info で実在するUNIQUEインデックス
// （列制約・テーブル制約由来の sqlite_autoindex も含む）を直接見る。
// (school_id, username) の学校内UNIQUEは2列なので対象外。
async function hasGlobalUniqueOnLoginColumns(db: any): Promise<boolean> {
  try {
    const list = await db.prepare('PRAGMA index_list(users)').all<any>()
    for (const idx of list.results || []) {
      if (!idx.unique) continue
      const info = await db.prepare(`PRAGMA index_info('${String(idx.name).replace(/'/g, "''")}')`).all<any>()
      const cols = (info.results || [])
        .slice()
        .sort((a: any, b: any) => a.seqno - b.seqno)
        .map((c: any) => c.name)
      if (cols.length === 1 && (cols[0] === 'username' || cols[0] === 'login_id')) return true
    }
    if (list.results) return false
  } catch {}
  // PRAGMAが使えない場合の保険: 定義SQLを緩く見る
  try {
    const row = await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").first<any>()
    const sql = row?.sql || ''
    return /["'`\[]?(username|login_id)["'`\]]?[^,()]*\bUNIQUE\b/i.test(sql)
      || /\bUNIQUE\s*\(\s*["'`\[]?(username|login_id)["'`\]]?\s*\)/i.test(sql)
  } catch { return false }
}

// users.username / login_id の全体UNIQUEを外し、学校内UNIQUEに変えるためのテーブル再構築。
// 同じログインID（例: T001）を学校ごとに使えるようにするため必須。
async function rebuildUsersIfGlobalUnique(db: any) {
  // 前回の中断残骸を先に回収する（users_new衝突で毎回失敗し続けるのを防ぐ）
  await recoverRebuildLeftover(db, 'users', 'users_new')
  if (!(await hasGlobalUniqueOnLoginColumns(db))) return
  console.error('[school] users の全体UNIQUEを解除して再構築します（学校内UNIQUEへ移行）')
  const cols = await tableColumns(db, 'users')
  if (!cols) return
  try {
    // 明示的に作られた全体UNIQUEインデックスは、再構築後のインデックス再作成から除く
    const skipIndexNames = new Set<string>()
    try {
      const list = await db.prepare('PRAGMA index_list(users)').all<any>()
      for (const idx of list.results || []) {
        if (!idx.unique || idx.origin !== 'c') continue
        const info = await db.prepare(`PRAGMA index_info('${String(idx.name).replace(/'/g, "''")}')`).all<any>()
        const idxCols = (info.results || []).map((c: any) => c.name)
        if (idxCols.length === 1 && (idxCols[0] === 'username' || idxCols[0] === 'login_id')) {
          skipIndexNames.add(idx.name)
        }
      }
    } catch {}
    // 元の定義を書き換える（型・既定値・CHECK・FKを維持し、全体UNIQUEだけ落とす）。
    // 定義が取れない場合だけPRAGMAから組み立てる。
    const row = await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").first<any>().catch(() => null)
    let newRootSql: string
    if (row?.sql) {
      newRootSql = stripLoginUnique(transformCreateTable(row.sql, 'users_new', new Map([['users', 'users_new']])))
    } else {
      const info = await db.prepare('PRAGMA table_info(users)').all<any>()
      const defs = info.results.map((c: any) => {
        if (c.pk) return `${quoteIdent(c.name)} INTEGER PRIMARY KEY AUTOINCREMENT`
        let d = `${quoteIdent(c.name)} ${c.type || 'TEXT'}`
        if (c.notnull) d += ' NOT NULL'
        if (c.dflt_value !== null && c.dflt_value !== undefined) d += ` DEFAULT ${c.dflt_value}`
        return d
      })
      newRootSql = `CREATE TABLE users_new (${defs.join(', ')})`
    }
    // FK参照元（sessions/posts/surveys等）ごと移す。単体DROPはD1で必ず失敗するか
    // CASCADEで子行を消すため（rebuildTableWithDependents のコメント参照）。
    await rebuildTableWithDependents(db, 'users', newRootSql, undefined, skipIndexNames)
    console.error('[school] users の全体UNIQUE解除が完了しました')
  } catch (e: any) {
    if (e?.code === 'd1_limit') throw e
    // バッチは原子的なので失敗時は旧usersがそのまま残る。
    // usersが存在する状態に戻せれば、再構築は次回起動で再試行されるので
    // ensure全体は失敗させない（運営画面まで巻き添えで落ちないように）。
    // 戻せない場合だけ投げて、次リクエストでensureを再試行させる。
    console.error('[school] users rebuild failed', e)
    await recoverRebuildLeftover(db, 'users', 'users_new').catch(() => {})
    if (!(await tableExists(db, 'users').catch(() => false))) throw e
  }
}

export async function getSchoolByCode(db: any, code: string): Promise<any | null> {
  const normalized = String(code || DEFAULT_SCHOOL_CODE).trim().toLowerCase()
  return cached(`school:code:${normalized}`, 60_000, async () => {
    const row = await db.prepare('SELECT * FROM schools WHERE code = ?').bind(normalized).first<any>().catch(() => null)
    return row ? schoolToPublic(row) : null
  })
}

export async function getSchoolById(db: any, id: number): Promise<any | null> {
  return cached(`school:id:${id}`, 60_000, async () => {
    const row = await db.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>().catch(() => null)
    return row ? schoolToPublic(row) : null
  })
}

export function invalidateSchoolCache(): void {
  cacheInvalidate('school:')
  // 学校停止・設定変更を認証キャッシュにも即反映する
  cacheInvalidate('auth:')
}
