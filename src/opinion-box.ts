// 意見箱: 生徒・先生から運営管理者への直接の意見・要望。
// 見られるのは運営管理者と投稿者本人だけ。学校の管理者・副管理者・先生には
// 一切見せない（学校側APIは自分のスレッドしか返さず、運営APIは運営セッション必須）。
// 学校ごとに分離し、運営画面でも学校ごとに分けて表示する。
import webpush from 'web-push'
import { sendPushToRow } from './push'
import { cacheInvalidate } from './cache'

let ensured = false
export async function ensureOpinionBox(db: any): Promise<void> {
  if (ensured) return
  await db.prepare(`CREATE TABLE IF NOT EXISTS opinion_box_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    sender_type TEXT NOT NULL,
    sender_name TEXT,
    body TEXT NOT NULL,
    is_read_by_user INTEGER DEFAULT 0,
    is_read_by_operator INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run()
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_opinion_box_school_user ON opinion_box_messages(school_id, user_id, id DESC)'
  ).run().catch(() => {})
  ensured = true
}

// 投稿者本人のスレッドだけ
export async function listOwnOpinionMessages(db: any, schoolId: number, userId: number, limit = 200): Promise<any[]> {
  await ensureOpinionBox(db)
  const rows = await db.prepare(
    `SELECT id, sender_type, sender_name, body, is_read_by_user, is_read_by_operator, created_at
     FROM opinion_box_messages WHERE school_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?`
  ).bind(schoolId, userId, Math.min(Math.max(limit, 1), 500)).all<any>()
  return (rows.results || []).reverse()
}

export async function countUnreadOpinionForUser(db: any, schoolId: number, userId: number): Promise<number> {
  await ensureOpinionBox(db)
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM opinion_box_messages WHERE school_id = ? AND user_id = ? AND sender_type = 'operator' AND is_read_by_user = 0"
  ).bind(schoolId, userId).first<any>().catch(() => null)
  return Number(row?.n || 0)
}

export async function markOpinionReadByUser(db: any, schoolId: number, userId: number): Promise<void> {
  await ensureOpinionBox(db)
  await db.prepare(
    "UPDATE opinion_box_messages SET is_read_by_user = 1 WHERE school_id = ? AND user_id = ? AND sender_type = 'operator' AND is_read_by_user = 0"
  ).bind(schoolId, userId).run().catch(() => {})
}

export async function markOpinionReadByOperator(db: any, schoolId: number, userId: number): Promise<void> {
  await ensureOpinionBox(db)
  await db.prepare(
    "UPDATE opinion_box_messages SET is_read_by_operator = 1 WHERE school_id = ? AND user_id = ? AND sender_type = 'user' AND is_read_by_operator = 0"
  ).bind(schoolId, userId).run().catch(() => {})
}

export async function insertOpinionMessage(
  db: any, schoolId: number, userId: number, senderType: 'user' | 'operator',
  senderName: string, body: string,
): Promise<number> {
  await ensureOpinionBox(db)
  const res = await db.prepare(
    `INSERT INTO opinion_box_messages (school_id, user_id, sender_type, sender_name, body, is_read_by_user, is_read_by_operator)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(schoolId, userId, senderType, senderName.slice(0, 100), body,
    senderType === 'user' ? 1 : 0, senderType === 'operator' ? 1 : 0).run()
  return Number(res?.meta?.last_row_id || 0)
}

// 運営画面用: 学校×投稿者ごとのスレッド要約（学校ごとに分けて返す）
export async function listOpinionThreads(db: any): Promise<any[]> {
  await ensureOpinionBox(db)
  const agg = await db.prepare(
    `SELECT o.school_id, o.user_id,
       SUM(CASE WHEN o.sender_type = 'user' AND o.is_read_by_operator = 0 THEN 1 ELSE 0 END) AS unread,
       COUNT(*) AS total, MAX(o.id) AS last_id,
       s.name AS school_name, s.code AS school_code, s.status AS school_status,
       u.name AS user_name, u.login_id, u.username, u.grade, u.class_num, u.number, u.role AS user_role
     FROM opinion_box_messages o
     JOIN schools s ON s.id = o.school_id
     LEFT JOIN users u ON u.id = o.user_id AND u.school_id = o.school_id
     GROUP BY o.school_id, o.user_id`
  ).all<any>().catch(() => ({ results: [] }))
  const rows = agg.results || []
  const lastIds = rows.map((r: any) => Number(r.last_id)).filter(Boolean)
  const lastById = new Map<number, any>()
  if (lastIds.length) {
    const last = await db.prepare(
      `SELECT id, sender_type, sender_name, body, created_at FROM opinion_box_messages
       WHERE id IN (${lastIds.map(() => '?').join(',')})`
    ).bind(...lastIds).all<any>().catch(() => ({ results: [] }))
    for (const r of last.results || []) lastById.set(Number(r.id), r)
  }
  return rows.map((r: any) => {
    const last = lastById.get(Number(r.last_id))
    return {
      school_id: r.school_id, school_name: r.school_name, school_code: r.school_code,
      school_status: r.school_status, user_id: r.user_id,
      user_name: r.user_name || last?.sender_name || '（削除済みユーザー）',
      login_id: r.login_id || r.username || '', grade: r.grade, class_num: r.class_num,
      number: r.number, user_role: r.user_role || '',
      unread: Number(r.unread || 0), total: Number(r.total || 0),
      last_body: last ? String(last.body).slice(0, 120) : '',
      last_sender_type: last?.sender_type || '', last_at: last?.created_at || '',
    }
  }).sort((x: any, y: any) =>
    (y.unread - x.unread) || String(y.last_at).localeCompare(String(x.last_at)) ||
    String(x.school_name).localeCompare(String(y.school_name), 'ja'))
}

// 運営画面用: 1スレッド（学校＋投稿者で必ず絞る。他校・他人の分は混ざらない）
export async function listOpinionThread(db: any, schoolId: number, userId: number): Promise<any[]> {
  await ensureOpinionBox(db)
  const rows = await db.prepare(
    `SELECT id, sender_type, sender_name, body, is_read_by_user, is_read_by_operator, created_at
     FROM opinion_box_messages WHERE school_id = ? AND user_id = ? ORDER BY id DESC LIMIT 500`
  ).bind(schoolId, userId).all<any>()
  return (rows.results || []).reverse()
}

// 投稿→運営: 運営端末へプッシュ
export async function notifyOperatorsOfOpinion(db: any, schoolName: string, senderName: string, body: string): Promise<void> {
  const publicKey = process.env.VAPID_PUBLIC_KEY || ''
  const privateKey = process.env.VAPID_PRIVATE_KEY || ''
  if (!publicKey || !privateKey) return
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', publicKey, privateKey)
    const rows = await db.prepare('SELECT id, subscription FROM operator_push_subscriptions')
      .all<any>().catch(() => ({ results: [] }))
    if (!rows.results?.length) return
    const payload = JSON.stringify({
      title: `📮 意見箱（${schoolName}）`,
      body: `${senderName}: ${body.slice(0, 100)}`,
      type: 'opinion_box', url: '/ops',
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

// 運営→投稿者: 本人だけに通知一覧＋プッシュ（学校の先生・管理者には送らない）
export async function notifyUserOfOpinionReply(db: any, schoolId: number, userId: number, body: string): Promise<void> {
  try {
    const title = '運営管理者から意見箱に返事があります'
    const text = body.slice(0, 500)
    await db.prepare(
      'INSERT INTO notifications (school_id, user_id, type, title, body, sent) VALUES (?, ?, ?, ?, ?, 1)'
    ).bind(schoolId, userId, 'opinion_box', title, text).run().catch(() => {})
    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
    const sub = await db.prepare(
      'SELECT user_id, push_subscription FROM notification_settings WHERE user_id = ? AND push_subscription IS NOT NULL'
    ).bind(userId).first<any>().catch(() => null)
    if (sub) {
      const payload = JSON.stringify({ title: `📮 ${title}`, body: text.slice(0, 100), type: 'opinion_box', url: '/' })
      await sendPushToRow(db, sub, payload).catch(() => {})
    }
  } catch {}
}
