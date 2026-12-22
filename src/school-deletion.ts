// 解約（学校停止）から15日後の学校データ削除
// - 学校停止時に schools.suspended_at を記録し、15日経過でその学校のデータだけを削除する
// - 15日以内に再開すれば suspended_at が消え、削除は取り消される
// - 自動実行: 起動後の最初のAPIリクエスト＋6時間ごとの定期チェック（Render無料枠でも動く形。
//   無料枠は無アクセスで眠るが、起きた最初のリクエストで期限超過分を処理する）
// - 手動削除: 運営画面から（停止中の学校のみ、学校コード入力の確認付き）
// 他校データには一切触れない。全削除クエリが対象校の school_id（または対象校の
// ユーザー/投稿/メッセージ等の子レコード）に限定されている。
import { ensureSchools, invalidateSchoolCache } from './school'
import { cacheInvalidate } from './cache'

export const DELETION_GRACE_DAYS = 15
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export function deletionScheduledAt(suspendedAt: string | null | undefined): string | null {
  if (!suspendedAt) return null
  const t = Date.parse(String(suspendedAt).replace(' ', 'T') + 'Z')
  if (isNaN(t)) return null
  return new Date(t + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString()
}

async function opsAudit(db: any, actor: any, action: string, detail: string) {
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS ops_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operator_id INTEGER, operator_name TEXT, action TEXT NOT NULL, detail TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`).run()
    await db.prepare('INSERT INTO ops_audit_logs (operator_id, operator_name, action, detail) VALUES (?, ?, ?, ?)')
      .bind(actor?.id ?? null, actor?.name || actor?.username || 'システム（自動削除）', action, String(detail).slice(0, 500)).run()
  } catch {}
}

// 子テーブル（school_idを持たないもの）。親レコードより先に、対象校分だけ消す。
const CHILD_DELETES: Array<[string, string]> = [
  ['reactions', `DELETE FROM reactions WHERE post_id IN (SELECT id FROM posts WHERE school_id = ?)
     OR message_id IN (SELECT id FROM messages WHERE school_id = ?)
     OR user_id IN (SELECT id FROM users WHERE school_id = ?)`],
  ['post_reads', `DELETE FROM post_reads WHERE post_id IN (SELECT id FROM posts WHERE school_id = ?)
     OR user_id IN (SELECT id FROM users WHERE school_id = ?)`],
  ['message_reads', `DELETE FROM message_reads WHERE message_id IN (SELECT id FROM messages WHERE school_id = ?)
     OR user_id IN (SELECT id FROM users WHERE school_id = ?)`],
  ['thread_members', `DELETE FROM thread_members WHERE thread_id IN (SELECT id FROM message_threads WHERE school_id = ?)
     OR user_id IN (SELECT id FROM users WHERE school_id = ?)`],
  ['survey_answers', `DELETE FROM survey_answers WHERE survey_id IN (SELECT id FROM surveys WHERE school_id = ?)
     OR user_id IN (SELECT id FROM users WHERE school_id = ?)`],
  ['survey_questions', 'DELETE FROM survey_questions WHERE survey_id IN (SELECT id FROM surveys WHERE school_id = ?)'],
  ['pe_checklist_logs', `DELETE FROM pe_checklist_logs WHERE item_id IN (SELECT id FROM pe_checklist_items WHERE school_id = ?)
     OR user_id IN (SELECT id FROM users WHERE school_id = ?)`],
  ['profile_change_logs', `DELETE FROM profile_change_logs WHERE user_id IN (SELECT id FROM users WHERE school_id = ?)
     OR changed_by IN (SELECT id FROM users WHERE school_id = ?)`],
  ['sessions', 'DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE school_id = ?)'],
  ['user_roles', 'DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE school_id = ?)'],
  ['notification_settings', 'DELETE FROM notification_settings WHERE user_id IN (SELECT id FROM users WHERE school_id = ?)'],
]

// school_id を持つテーブル（子→親の順。users は最後から2番目、schools 行は最後）
const SCHOOL_TABLE_DELETES = [
  'post_claims', 'profile_change_requests', 'profile_edit_permissions', 'notifications',
  'registration_tokens', 'consultations', 'questions', 'messages', 'message_threads',
  'surveys', 'pe_rentals', 'pe_checklist_items', 'files', 'admin_settings',
  'audit_logs', 'school_backups', 'operator_messages', 'opinion_box_messages', 'operator_notices', 'cross_school_blocks', 'posts', 'users',
]

async function existingTables(db: any): Promise<Set<string>> {
  const rows = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<any>()
  return new Set((rows.results || []).map((r: any) => r.name))
}

export type SchoolDeletionResult = {
  school_id: number; code: string; name: string
  users: number; posts: number; files: number; total_rows: number
}

// 対象校のデータをすべて削除する。停止中（または削除途中）の学校だけが対象。
// requireDue=true（自動実行）の場合は停止から15日経過していることも条件に含める。
// 再開と競合した場合は status の条件付き更新で弾かれ、削除は行われない。
export async function deleteSchoolData(
  db: any, r2: any, schoolId: number,
  opts: { actor?: any; requireDue?: boolean } = {},
): Promise<SchoolDeletionResult | null> {
  await ensureSchools(db)
  const school = await db.prepare('SELECT id, code, name, status, suspended_at FROM schools WHERE id = ?')
    .bind(schoolId).first<any>()
  if (!school) return null
  if (school.status !== 'suspended' && school.status !== 'deleting') return null

  // 削除中へ遷移させる（再開操作との競合防止。条件を満たさなければ何もしない）
  const dueCond = opts.requireDue
    ? ` AND (status = 'deleting' OR (suspended_at IS NOT NULL AND suspended_at <= datetime('now', '-${DELETION_GRACE_DAYS} days')))`
    : ''
  const claim = await db.prepare(
    `UPDATE schools SET status = 'deleting', updated_at = datetime('now')
     WHERE id = ? AND status IN ('suspended', 'deleting')${dueCond}`
  ).bind(schoolId).run()
  if (!claim.meta?.changes) return null
  invalidateSchoolCache()

  const tables = await existingTables(db)
  const countOf = async (table: string) => {
    if (!tables.has(table)) return 0
    const row = await db.prepare(`SELECT COUNT(*) as cnt FROM ${table} WHERE school_id = ?`).bind(schoolId).first<any>().catch(() => null)
    return row?.cnt || 0
  }
  const summary = {
    school_id: school.id, code: school.code, name: school.name,
    users: await countOf('users'), posts: await countOf('posts'), files: await countOf('files'),
    total_rows: 0,
  }

  try {
    // 1) ファイル実体（R2）を先に消す。失敗したらDBは残して次回に再試行する
    //    （DBだけ消えると実体が孤児化し、後から追えなくなるため）
    // バックアップ実体も個人情報を含むため、学校削除時に必ず一緒に消す
    if (tables.has('school_backups') && r2) {
      const brows = await db.prepare('SELECT r2_key FROM school_backups WHERE school_id = ?').bind(schoolId).all<any>().catch(() => ({ results: [] }))
      const bkeys = (brows.results || []).map((r: any) => r.r2_key).filter(Boolean)
      for (let i = 0; i < bkeys.length; i += 10) {
        await Promise.all(bkeys.slice(i, i + 10).map((k: string) => r2.delete(k)))
      }
    }
    if (tables.has('files')) {
      const rows = await db.prepare('SELECT r2_key FROM files WHERE school_id = ?').bind(schoolId).all<any>()
      const keys = (rows.results || []).map((r: any) => r.r2_key).filter(Boolean)
      if (keys.length && !r2) throw new Error('ファイルストレージに接続できないため削除を中止しました')
      for (let i = 0; i < keys.length; i += 10) {
        await Promise.all(keys.slice(i, i + 10).map((k: string) => r2.delete(k)))
      }
    }
    // 2) 子テーブル→学校テーブル→users→schools の順に、対象校分だけ削除
    for (const [table, sql] of CHILD_DELETES) {
      if (!tables.has(table)) continue
      const binds = (sql.match(/\?/g) || []).length
      const res = await db.prepare(sql).bind(...Array(binds).fill(schoolId)).run()
      summary.total_rows += res.meta?.changes || 0
    }
    for (const table of SCHOOL_TABLE_DELETES) {
      if (!tables.has(table)) continue
      const res = await db.prepare(`DELETE FROM ${table} WHERE school_id = ?`).bind(schoolId).run()
      summary.total_rows += res.meta?.changes || 0
    }
    await db.prepare('DELETE FROM schools WHERE id = ?').bind(schoolId).run()
  } catch (e) {
    // 途中失敗時は停止中へ戻し、次回の定期チェック／手動削除で再試行できるようにする
    await db.prepare(`UPDATE schools SET status = 'suspended' WHERE id = ? AND status = 'deleting'`)
      .bind(schoolId).run().catch(() => {})
    invalidateSchoolCache()
    throw e
  }

  invalidateSchoolCache()
  cacheInvalidate('auth:')
  cacheInvalidate('posts:')
  cacheInvalidate('roles:')
  await opsAudit(db, opts.actor, opts.requireDue ? 'school_auto_delete' : 'school_delete',
    `${school.name} (${school.code}) のデータを削除しました（ユーザー${summary.users}人・投稿${summary.posts}件・ファイル${summary.files}件）`)
  return summary
}

// 期限を過ぎた停止校をすべて削除する
export async function runDueSchoolDeletions(db: any, r2: any): Promise<SchoolDeletionResult[]> {
  await ensureSchools(db)
  const rows = await db.prepare(
    `SELECT id FROM schools
     WHERE status = 'deleting'
        OR (status = 'suspended' AND suspended_at IS NOT NULL
            AND suspended_at <= datetime('now', '-${DELETION_GRACE_DAYS} days'))
     ORDER BY id ASC LIMIT 20`
  ).all<any>()
  const done: SchoolDeletionResult[] = []
  for (const row of rows.results || []) {
    try {
      const r = await deleteSchoolData(db, r2, row.id, { requireDue: true })
      if (r) done.push(r)
    } catch (e) {
      console.error('[school-deletion] auto delete failed', row.id, e)
    }
  }
  return done
}

let _lastCheckAt = 0
let _running: Promise<any> | null = null
// リクエスト処理を止めない定期チェック（6時間に1回まで、同時実行なし）
export function maybeRunDueSchoolDeletions(db: any, r2: any): void {
  if (!db || _running) return
  const now = Date.now()
  if (now - _lastCheckAt < CHECK_INTERVAL_MS) return
  _lastCheckAt = now
  _running = runDueSchoolDeletions(db, r2)
    .catch((e) => console.error('[school-deletion] check failed', e))
    .finally(() => { _running = null })
}
