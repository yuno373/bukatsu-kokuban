// 掲示板（運営管理者だけが投稿できるお知らせ）
// 学校側の生徒・先生・管理者は見るだけ。school_id が NULL のお知らせは全校向け、
// 学校IDが入っているものはその学校だけに表示する（他校には出さない）。
import { cacheInvalidate } from './cache'
import { sendPushToRow } from './push'

let ensured: Promise<void> | null = null
export function ensureOperatorNotices(db: any): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS operator_notices (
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
      )`).run()
      await db.prepare(
        'CREATE INDEX IF NOT EXISTS idx_operator_notices_school ON operator_notices(school_id, id DESC)'
      ).run()
    })().catch((e: any) => { ensured = null; throw e })
  }
  return ensured
}

// 学校側の掲示板表示用（posts と同じ形で返す）
export async function listNoticesForSchool(db: any, schoolId: number, limit = 20, offset = 0): Promise<any[]> {
  await ensureOperatorNotices(db)
  const rows = await db.prepare(
    `SELECT id, school_id, title, content, is_important, expires_at, created_at, updated_at
     FROM operator_notices
     WHERE (school_id IS NULL OR school_id = ?)
       AND (expires_at IS NULL OR expires_at > datetime('now'))
     ORDER BY is_important DESC, created_at DESC, id DESC
     LIMIT ? OFFSET ?`
  ).bind(schoolId, limit, offset).all<any>()
  return (rows.results || []).map((n: any) => ({
    ...n,
    category: 'bulletin',
    target: null,
    author_id: 0,
    author_name: '運営管理者',
    author_role: 'operator',
    file_url: null,
    file_type: null,
    reactions: [],
    is_read: true,
    claim_count: 0,
    is_claimed: false,
  }))
}

// 運営画面用（学校名付き・期限切れも含む）
export async function listAllNotices(db: any, limit = 100): Promise<any[]> {
  await ensureOperatorNotices(db)
  const rows = await db.prepare(
    `SELECT n.*, s.name AS school_name, s.code AS school_code
     FROM operator_notices n LEFT JOIN schools s ON s.id = n.school_id
     ORDER BY n.created_at DESC, n.id DESC LIMIT ?`
  ).bind(limit).all<any>()
  return rows.results || []
}

export async function insertNotice(
  db: any, schoolId: number | null, operatorId: number | null, operatorName: string,
  title: string | null, content: string, isImportant: boolean, expiresAt: string | null,
): Promise<number> {
  await ensureOperatorNotices(db)
  const r = await db.prepare(
    `INSERT INTO operator_notices (school_id, operator_id, operator_name, title, content, is_important, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(schoolId, operatorId, operatorName, title, content, isImportant ? 1 : 0, expiresAt).run()
  return r.meta?.last_row_id || 0
}

export async function deleteNotice(db: any, id: number): Promise<boolean> {
  await ensureOperatorNotices(db)
  const r = await db.prepare('DELETE FROM operator_notices WHERE id = ?').bind(id).run()
  return !!(r.meta?.changes)
}

// お知らせを対象校の全員へ通知（通知一覧＋プッシュ）。掲示板キャッシュも消す。
export async function notifySchoolsOfNotice(
  db: any, schoolId: number | null, title: string | null, content: string,
): Promise<void> {
  cacheInvalidate('posts:')
  cacheInvalidate('notif:')
  cacheInvalidate('notifcount:')
  const head = (title || content).slice(0, 80)
  try {
    if (schoolId) {
      await db.prepare(
        `INSERT INTO notifications (school_id, user_id, type, title, body, created_by)
         SELECT school_id, id, 'system_notice', '運営管理者からのお知らせ', ?, NULL
         FROM users WHERE school_id = ? AND is_active = 1`
      ).bind(head, schoolId).run()
    } else {
      await db.prepare(
        `INSERT INTO notifications (school_id, user_id, type, title, body, created_by)
         SELECT u.school_id, u.id, 'system_notice', '運営管理者からのお知らせ', ?, NULL
         FROM users u JOIN schools s ON s.id = u.school_id
         WHERE u.is_active = 1 AND s.status = 'active'`
      ).bind(head).run()
    }
  } catch (e) {
    console.error('[operator-notices] notification insert failed', e)
  }
  try {
    const rows = schoolId
      ? await db.prepare(
          `SELECT ns.user_id, ns.push_subscription FROM notification_settings ns
           JOIN users u ON u.id = ns.user_id
           WHERE u.school_id = ? AND u.is_active = 1
             AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''`
        ).bind(schoolId).all<any>()
      : await db.prepare(
          `SELECT ns.user_id, ns.push_subscription FROM notification_settings ns
           JOIN users u ON u.id = ns.user_id JOIN schools s ON s.id = u.school_id
           WHERE u.is_active = 1 AND s.status = 'active'
             AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''`
        ).all<any>()
    const payload = JSON.stringify({ title: '運営管理者からのお知らせ', body: head, type: 'bulletin' })
    await Promise.allSettled((rows.results || []).map((row: any) => sendPushToRow(db, row, payload)))
  } catch (e) {
    console.error('[operator-notices] push failed', e)
  }
}
