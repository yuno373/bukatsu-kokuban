// 学校管理者（管理者・副管理者）と運営者の直接メッセージ。
// 学校ごとに完全に分離する: 全クエリが school_id で絞られ、学校側は自校の
// スレッドしか読めない。生徒・先生はアクセスできない（ルート側で判定）。
// 運営者は学校内の投稿・相談・生徒メッセージには触れないが、この窓口だけは
// 学校管理者との連絡用に運営画面から読み書きできる。
import webpush from 'web-push'
import { sendPushToRow } from './push'
import { cacheInvalidate } from './cache'

let ensured = false
export async function ensureOperatorMessages(db: any): Promise<void> {
  if (ensured) return
  await db.prepare(`CREATE TABLE IF NOT EXISTS operator_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER NOT NULL,
    sender_type TEXT NOT NULL,
    sender_user_id INTEGER,
    sender_name TEXT,
    body TEXT NOT NULL,
    is_read_by_school INTEGER DEFAULT 0,
    is_read_by_operator INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run()
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_operator_messages_school ON operator_messages(school_id, id DESC)'
  ).run().catch(() => {})
  ensured = true
}

export async function listSchoolOperatorMessages(db: any, schoolId: number, limit = 200): Promise<any[]> {
  await ensureOperatorMessages(db)
  const rows = await db.prepare(
    `SELECT id, sender_type, sender_user_id, sender_name, body, is_read_by_school, is_read_by_operator, created_at
     FROM operator_messages WHERE school_id = ? ORDER BY id DESC LIMIT ?`
  ).bind(schoolId, Math.min(Math.max(limit, 1), 500)).all<any>()
  return (rows.results || []).reverse()
}

export async function countUnreadForSchool(db: any, schoolId: number): Promise<number> {
  await ensureOperatorMessages(db)
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM operator_messages WHERE school_id = ? AND sender_type = 'operator' AND is_read_by_school = 0"
  ).bind(schoolId).first<any>().catch(() => null)
  return Number(row?.n || 0)
}

export async function markReadBySchool(db: any, schoolId: number): Promise<void> {
  await ensureOperatorMessages(db)
  await db.prepare(
    "UPDATE operator_messages SET is_read_by_school = 1 WHERE school_id = ? AND sender_type = 'operator' AND is_read_by_school = 0"
  ).bind(schoolId).run().catch(() => {})
}

export async function markReadByOperator(db: any, schoolId: number): Promise<void> {
  await ensureOperatorMessages(db)
  await db.prepare(
    "UPDATE operator_messages SET is_read_by_operator = 1 WHERE school_id = ? AND sender_type = 'school' AND is_read_by_operator = 0"
  ).bind(schoolId).run().catch(() => {})
}

// 運営画面用: 学校ごとのスレッド要約（未読数・最新メッセージ）
export async function listOperatorThreads(db: any): Promise<any[]> {
  await ensureOperatorMessages(db)
  const schools = await db.prepare(
    'SELECT id, code, name, status FROM schools ORDER BY id ASC'
  ).all<any>()
  const agg = await db.prepare(
    `SELECT school_id,
       SUM(CASE WHEN sender_type = 'school' AND is_read_by_operator = 0 THEN 1 ELSE 0 END) AS unread,
       COUNT(*) AS total,
       MAX(id) AS last_id
     FROM operator_messages GROUP BY school_id`
  ).all<any>().catch(() => ({ results: [] }))
  const bySchool = new Map<number, any>()
  for (const r of agg.results || []) bySchool.set(Number(r.school_id), r)
  const lastIds = (agg.results || []).map((r: any) => Number(r.last_id)).filter(Boolean)
  const lastById = new Map<number, any>()
  if (lastIds.length) {
    const rows = await db.prepare(
      `SELECT id, school_id, sender_type, sender_name, body, created_at FROM operator_messages
       WHERE id IN (${lastIds.map(() => '?').join(',')})`
    ).bind(...lastIds).all<any>().catch(() => ({ results: [] }))
    for (const r of rows.results || []) lastById.set(Number(r.id), r)
  }
  return (schools.results || []).map((s: any) => {
    const a = bySchool.get(Number(s.id))
    const last = a ? lastById.get(Number(a.last_id)) : null
    return {
      school_id: s.id, code: s.code, name: s.name, status: s.status,
      unread: Number(a?.unread || 0), total: Number(a?.total || 0),
      last_body: last ? String(last.body).slice(0, 120) : '',
      last_sender_type: last?.sender_type || '',
      last_sender_name: last?.sender_name || '',
      last_at: last?.created_at || '',
    }
  }).sort((x: any, y: any) =>
    (y.unread - x.unread) || String(y.last_at).localeCompare(String(x.last_at)) || (x.school_id - y.school_id))
}

export async function insertOperatorMessage(
  db: any, schoolId: number, senderType: 'school' | 'operator',
  senderUserId: number | null, senderName: string, body: string,
): Promise<number> {
  await ensureOperatorMessages(db)
  const res = await db.prepare(
    `INSERT INTO operator_messages (school_id, sender_type, sender_user_id, sender_name, body, is_read_by_school, is_read_by_operator)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(schoolId, senderType, senderUserId, senderName.slice(0, 100), body,
    senderType === 'school' ? 1 : 0, senderType === 'operator' ? 1 : 0).run()
  return Number(res?.meta?.last_row_id || 0)
}

// 学校→運営: 運営端末へプッシュ（/opsで通知を有効にした端末のみ）
export async function notifyOperatorsOfMessage(db: any, schoolName: string, senderName: string, body: string): Promise<void> {
  const publicKey = process.env.VAPID_PUBLIC_KEY || ''
  const privateKey = process.env.VAPID_PRIVATE_KEY || ''
  if (!publicKey || !privateKey) return
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', publicKey, privateKey)
    const rows = await db.prepare('SELECT id, subscription FROM operator_push_subscriptions')
      .all<any>().catch(() => ({ results: [] }))
    if (!rows.results?.length) return
    const payload = JSON.stringify({
      title: `💬 ${schoolName}の管理者からメッセージ`,
      body: `${senderName}: ${body.slice(0, 100)}`,
      type: 'operator_message', url: '/ops',
    })
    await Promise.allSettled(rows.results.map(async (r: any) => {
      try {
        await webpush.sendNotification(JSON.parse(r.subscription), payload, { TTL: 24 * 60 * 60, urgency: 'high' })
      } catch (e: any) {
        const sc = e?.statusCode || e?.errors?.[0]?.statusCode
        if (sc === 410 || sc === 404 || sc === 403) {
          await db.prepare('DELETE FROM operator_push_subscriptions WHERE id = ?').bind(r.id).run().catch(() => {})
        }
      }
    }))
  } catch {}
}

// 運営→学校: その学校の管理者・副管理者へ通知一覧＋プッシュ
export async function notifySchoolAdminsOfMessage(db: any, schoolId: number, body: string): Promise<void> {
  try {
    const admins = await db.prepare(
      `SELECT DISTINCT u.id FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.school_id = ? AND COALESCE(u.is_active, 1) = 1
         AND (u.role IN ('admin', 'sub_admin') OR ur.role IN ('admin', 'sub_admin'))`
    ).bind(schoolId).all<any>()
    const ids = (admins.results || []).map((r: any) => Number(r.id))
    if (!ids.length) return
    const title = '運営者からメッセージ'
    const text = body.slice(0, 500)
    for (const id of ids) {
      await db.prepare(
        'INSERT INTO notifications (school_id, user_id, type, title, body, sent) VALUES (?, ?, ?, ?, ?, 1)'
      ).bind(schoolId, id, 'operator_message', title, text).run().catch(() => {})
    }
    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
    const subs = await db.prepare(
      `SELECT user_id, push_subscription FROM notification_settings
       WHERE user_id IN (${ids.map(() => '?').join(',')}) AND push_subscription IS NOT NULL`
    ).bind(...ids).all<any>().catch(() => ({ results: [] }))
    const payload = JSON.stringify({ title: `💬 ${title}`, body: text.slice(0, 100), type: 'operator_message', url: '/' })
    await Promise.allSettled((subs.results || []).map((r: any) => sendPushToRow(db, r, payload)))
  } catch {}
}
