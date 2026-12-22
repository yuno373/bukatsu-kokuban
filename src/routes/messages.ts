import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import webpush from 'web-push'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, checkLen, isValidFileUrl, auditLog, isOwnSchoolFileUrl } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate } from '../cache'
import { hasCrossSchoolUserIds, CROSS_SCHOOL_ERROR } from '../cross-school-guard'
import { sendPushToRow } from '../push'

const vapidKey = process.env.VAPID_PUBLIC_KEY || ''
const vprKey = process.env.VAPID_PRIVATE_KEY || ''
const vsub = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
if (vapidKey && vprKey) webpush.setVapidDetails(vsub, vapidKey, vprKey)

type Bindings = { DB: any }
const messages = new Hono<{ Bindings: Bindings }>()
let _tablesEnsured = false

async function ensureTables(db: any) {
  if (_tablesEnsured) return
  await db.prepare(`CREATE TABLE IF NOT EXISTS message_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    type TEXT NOT NULL DEFAULT 'direct',
    created_by INTEGER NOT NULL,
    is_pinned INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS thread_members (
    thread_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (thread_id, user_id)
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    content TEXT DEFAULT '',
    file_url TEXT,
    file_type TEXT,
    is_deleted INTEGER DEFAULT 0,
    edited_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS message_reads (
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (message_id, user_id)
  )`).run()
  // 既存テーブルに不足カラムを追加（マイグレーション未実行対策）
  const alters = [
    "ALTER TABLE messages ADD COLUMN is_deleted INTEGER DEFAULT 0",
    "ALTER TABLE messages ADD COLUMN edited_at DATETIME",
    "ALTER TABLE message_threads ADD COLUMN is_pinned INTEGER DEFAULT 0",
    "ALTER TABLE message_threads ADD COLUMN is_archived INTEGER DEFAULT 0",
    "ALTER TABLE message_threads ADD COLUMN deleted_at DATETIME",
    // ピン留め・非表示はメンバー個人ごと（他人に影響させない）
    "ALTER TABLE thread_members ADD COLUMN is_pinned INTEGER DEFAULT 0",
    "ALTER TABLE thread_members ADD COLUMN hidden_at DATETIME",
  ]
  for (const sql of alters) {
    try { await db.prepare(sql).run() } catch {}
  }
  _tablesEnsured = true
}

async function getUser(c: any) { return getAuthUser(c) }

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }

// スレッド一覧
messages.get('/threads', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const threadType = c.req.query('type') || 'all'
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))

  let query = `
    SELECT mt.*, tm.user_id, tm.is_pinned as my_is_pinned,
      (SELECT content FROM messages WHERE thread_id = mt.id AND is_deleted = 0 ORDER BY created_at DESC LIMIT 1) as last_message,
      (SELECT created_at FROM messages WHERE thread_id = mt.id ORDER BY created_at DESC LIMIT 1) as last_message_at,
      (SELECT COUNT(*) FROM messages m WHERE m.thread_id = mt.id AND m.is_deleted = 0 AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id = m.id AND mr.user_id = ?)) as unread_count
    FROM message_threads mt
    JOIN thread_members tm ON mt.id = tm.thread_id
    WHERE tm.user_id = ? AND mt.school_id = ? AND mt.deleted_at IS NULL AND tm.hidden_at IS NULL
  `
  // captain_groupは部長チャット専用テーブルに分離
  let params: any[] = [user.id, user.id, user.school_id || 1]

  if (threadType === 'captain') {
    query += " AND mt.type = 'captain_group'"
  } else if (threadType === 'direct') {
    query += " AND mt.type = 'direct'"
  } else if (threadType === 'group') {
    query += " AND mt.type = 'group'"
  } else {
    // 'all'の場合はcaptain_groupを除外（別タブで表示）
    query += " AND mt.type != 'captain_group'"
  }

  query += ' ORDER BY tm.is_pinned DESC, last_message_at DESC'

  const threads = await c.env.DB.prepare(query).bind(...params).all<any>()

  const threadIds = threads.results.map((t: any) => t.id)
  const memberMap: Record<number, any[]> = {}
  if (threadIds.length > 0) {
    const ph = threadIds.map(() => '?').join(',')
    const members = await c.env.DB.prepare(
      `SELECT tm.thread_id, u.id, u.name, u.role FROM thread_members tm JOIN users u ON tm.user_id = u.id AND u.school_id = ? WHERE tm.thread_id IN (${ph})`
    ).bind(user.school_id || 1, ...threadIds).all<any>()
    members.results.forEach((m: any) => { (memberMap[m.thread_id] ||= []).push({ id: m.id, name: m.name, role: m.role }) })
  }
  const enriched = threads.results.map((t: any) => ({ ...t, members: memberMap[t.id] || [] }))

  return c.json({ threads: enriched })
})

// キャプテンスレッド（部長・委員長チャット）専用
messages.get('/captain-threads', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const roles = await getUserRoles(c.env.DB, user.id)
  const canAccess = roles.some((r: string) => ['admin', 'sub_admin', 'teacher', 'captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council'].includes(r))
  if (!canAccess) return c.json({ error: '権限がありません' }, 403)

  let query = `
    SELECT mt.*, tm.user_id, tm.is_pinned as my_is_pinned,
      (SELECT content FROM messages WHERE thread_id = mt.id AND is_deleted = 0 ORDER BY created_at DESC LIMIT 1) as last_message,
      (SELECT created_at FROM messages WHERE thread_id = mt.id ORDER BY created_at DESC LIMIT 1) as last_message_at,
      (SELECT COUNT(*) FROM messages m WHERE m.thread_id = mt.id AND m.is_deleted = 0 AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id = m.id AND mr.user_id = ?)) as unread_count
    FROM message_threads mt
    JOIN thread_members tm ON mt.id = tm.thread_id
    WHERE tm.user_id = ? AND mt.school_id = ? AND mt.deleted_at IS NULL AND tm.hidden_at IS NULL AND mt.type = 'captain_group'
    ORDER BY tm.is_pinned DESC, last_message_at DESC
  `

  const threads = await c.env.DB.prepare(query).bind(user.id, user.id, user.school_id || 1).all<any>()
  const threadIds = threads.results.map((t: any) => t.id)
  const memberMap: Record<number, any[]> = {}
  if (threadIds.length > 0) {
    const ph = threadIds.map(() => '?').join(',')
    const members = await c.env.DB.prepare(
      `SELECT tm.thread_id, u.id, u.name, u.role FROM thread_members tm JOIN users u ON tm.user_id = u.id AND u.school_id = ? WHERE tm.thread_id IN (${ph})`
    ).bind(user.school_id || 1, ...threadIds).all<any>()
    members.results.forEach((m: any) => { (memberMap[m.thread_id] ||= []).push({ id: m.id, name: m.name, role: m.role }) })
  }
  const enriched = threads.results.map((t: any) => ({ ...t, members: memberMap[t.id] || [] }))

  return c.json({ threads: enriched })
})

// スレッド作成
messages.post('/threads', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  if (!rateLimit(`thread:${user.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { name, type, member_ids } = await c.req.json()
  if (!['direct', 'group', 'captain_group'].includes(type)) return c.json({ error: '種類が正しくありません' }, 400)
  if (!Array.isArray(member_ids) || member_ids.length === 0 || member_ids.length > 100 ||
      !member_ids.every((i: any) => Number.isInteger(i) && i > 0)) {
    return c.json({ error: 'メンバーが正しくありません' }, 400)
  }
  if (type === 'direct' && member_ids.length !== 1) return c.json({ error: 'メンバーが正しくありません' }, 400)
  const nameErr = checkLen(name, 100, 'グループ名')
  if (nameErr) return c.json({ error: nameErr }, 400)
  const roles = await getUserRoles(c.env.DB, user.id)

  // メンバーは全員自校のユーザーだけ（他校ID指定は即遮断して記録）
  if (await hasCrossSchoolUserIds(c, user, member_ids, 'thread_member')) {
    return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
  }
  const memberCheck = await c.env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM users WHERE school_id = ? AND id IN (${member_ids.map(() => '?').join(',')})`
  ).bind(user.school_id || 1, ...member_ids).first<any>()
  if ((memberCheck?.cnt || 0) !== new Set(member_ids).size) {
    return c.json({ error: 'メンバーが見つかりません' }, 404)
  }

  // 生徒同士DM禁止
  if (type === 'direct' && !roles.some((r: string) => ['admin', 'teacher'].includes(r))) {
    const targetUser = await c.env.DB.prepare('SELECT id FROM users WHERE id = ? AND school_id = ?')
      .bind(member_ids[0], user.school_id || 1).first<any>()
    if (targetUser) {
      const targetRoles = await getUserRoles(c.env.DB, targetUser.id)
      const isTargetStudent = !targetRoles.some((r: string) => ['admin', 'teacher'].includes(r))
      if (isTargetStudent) {
        return c.json({ error: '生徒同士のメッセージは送れません' }, 403)
      }
    }
  }

  if (type === 'captain_group') {
    const canCreate = roles.some((r: string) => ['admin', 'sub_admin', 'teacher', 'captain', 'chairman', 'student_council'].includes(r))
    if (!canCreate) return c.json({ error: '権限がありません' }, 403)
  }

  if (type === 'group') {
    const memberStaff = await c.env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.school_id = ? AND ur.role IN ('admin', 'teacher') AND ur.user_id IN (${member_ids.map(() => '?').join(',')})`
    ).bind(user.school_id || 1, ...member_ids).first<any>()
    const hasStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r)) || (memberStaff?.cnt || 0) > 0
    if (!hasStaff) {
      return c.json({ error: 'グループには先生が必要です' }, 403)
    }
  }

  // 既存のDMスレッドをチェック（同じ相手との重複防止）
  if (type === 'direct' && member_ids.length === 1) {
    const existingThreads = await c.env.DB.prepare(`
      SELECT mt.id FROM message_threads mt
      WHERE mt.type = 'direct' AND mt.school_id = ? AND mt.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM thread_members WHERE thread_id = mt.id AND user_id = ?)
      AND EXISTS (SELECT 1 FROM thread_members WHERE thread_id = mt.id AND user_id = ?)
    `).bind(user.school_id || 1, user.id, member_ids[0]).all<any>()

    if (existingThreads.results.length > 0) {
      return c.json({ success: true, thread_id: existingThreads.results[0].id, existing: true })
    }
  }

  const result = await c.env.DB.prepare(
    'INSERT INTO message_threads (school_id, name, type, created_by) VALUES (?, ?, ?, ?)'
  ).bind(user.school_id || 1, name || null, type, user.id).run()

  const threadId = result.meta.last_row_id

  const allMembers = [user.id, ...(member_ids || []).filter((id: number) => id !== user.id)]
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO thread_members (thread_id, user_id) VALUES ${allMembers.map(() => '(?, ?)').join(', ')}`
  ).bind(...allMembers.flatMap((id: number) => [threadId, id])).run()

  return c.json({ success: true, thread_id: threadId, existing: false })
})

// スレッド詳細（メンバー含む）
messages.get('/threads/:id', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const threadId = parseInt(c.req.param('id'))

  const thread = await c.env.DB.prepare(
    'SELECT mt.*, tm.user_id FROM message_threads mt JOIN thread_members tm ON mt.id = tm.thread_id WHERE mt.id = ? AND mt.school_id = ? AND tm.user_id = ? AND mt.deleted_at IS NULL'
  ).bind(threadId, user.school_id || 1, user.id).first<any>()
  if (!thread) return c.json({ error: '見つかりません' }, 404)

  const members = await c.env.DB.prepare(
    'SELECT u.id, u.name, u.role FROM users u JOIN thread_members tm ON u.id = tm.user_id WHERE tm.thread_id = ? AND u.school_id = ?'
  ).bind(threadId, user.school_id || 1).all<any>()

  return c.json({ thread: { ...thread, members: members.results } })
})

// スレッドピン留め
messages.post('/threads/:id/pin', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const threadId = parseInt(c.req.param('id'))

  const member = await c.env.DB.prepare(
    'SELECT tm.* FROM thread_members tm JOIN message_threads mt ON mt.id = tm.thread_id WHERE tm.thread_id = ? AND mt.school_id = ? AND tm.user_id = ?'
  ).bind(threadId, user.school_id || 1, user.id).first()
  if (!member) return c.json({ error: 'メンバーが見つかりません' }, 403)

  await ensureTables(c.env.DB)
  const mine = await c.env.DB.prepare('SELECT is_pinned FROM thread_members WHERE thread_id = ? AND user_id = ?').bind(threadId, user.id).first<any>()
  const newPinned = mine?.is_pinned ? 0 : 1
  await c.env.DB.prepare('UPDATE thread_members SET is_pinned = ? WHERE thread_id = ? AND user_id = ?').bind(newPinned, threadId, user.id).run()

  return c.json({ success: true, is_pinned: newPinned })
})

// スレッド削除（アーカイブ）
messages.delete('/threads/:id', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const threadId = parseInt(c.req.param('id'))

  const member = await c.env.DB.prepare(
    'SELECT tm.* FROM thread_members tm JOIN message_threads mt ON mt.id = tm.thread_id WHERE tm.thread_id = ? AND mt.school_id = ? AND tm.user_id = ?'
  ).bind(threadId, user.school_id || 1, user.id).first()
  if (!member) return c.json({ error: 'メンバーが見つかりません' }, 403)

  // 自分の画面からだけ消す（他のメンバーには影響しない）
  await c.env.DB.prepare(
    "UPDATE thread_members SET hidden_at = datetime('now') WHERE thread_id = ? AND user_id = ?"
  ).bind(threadId, user.id).run()

  return c.json({ success: true })
})

// メッセージ一覧
messages.get('/threads/:threadId/messages', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const threadId = parseInt(c.req.param('threadId'))

  const member = await c.env.DB.prepare(
    'SELECT tm.* FROM thread_members tm JOIN message_threads mt ON mt.id = tm.thread_id WHERE tm.thread_id = ? AND mt.school_id = ? AND tm.user_id = ?'
  ).bind(threadId, user.school_id || 1, user.id).first()
  if (!member) return c.json({ error: 'このトークのメンバーではありません' }, 403)

  const msgList = await c.env.DB.prepare(`
    SELECT m.*, u.name as sender_name, u.role as sender_role
    FROM messages m JOIN users u ON m.sender_id = u.id AND u.school_id = m.school_id
    WHERE m.thread_id = ? AND m.school_id = ? AND m.is_deleted = 0
    ORDER BY m.id DESC
    LIMIT 100
  `).bind(threadId, user.school_id || 1).all<any>()
  msgList.results.reverse()

  // 既読記録（1クエリでまとめて。以前は1件ずつ最大200回書いていた）
  await c.env.DB.prepare(
    'INSERT OR IGNORE INTO message_reads (message_id, user_id) SELECT id, ? FROM messages WHERE thread_id = ? AND is_deleted = 0 AND sender_id != ?'
  ).bind(user.id, threadId, user.id).run().catch(() => {})
  cacheInvalidate(`unread:${user.id}`)

  // 各メッセージの既読者を取得
  const msgIds = msgList.results.map((m: any) => m.id)
  let readMap: Record<number, any[]> = {}
  if (msgIds.length > 0) {
    const placeholders = msgIds.map(() => '?').join(',')
    const reads = await c.env.DB.prepare(
      `SELECT mr.message_id, u.id, u.name FROM message_reads mr JOIN users u ON mr.user_id = u.id AND u.school_id = ? WHERE mr.message_id IN (${placeholders}) ORDER BY mr.read_at ASC`
    ).bind(user.school_id || 1, ...msgIds).all<any>()
    reads.results.forEach((r: any) => {
      if (!readMap[r.message_id]) readMap[r.message_id] = []
      readMap[r.message_id].push({ id: r.id, name: r.name })
    })
  }

  const enriched = msgList.results.map((m: any) => ({
    ...m,
    readers: readMap[m.id] || []
  }))

  return c.json({ messages: enriched })
})

// メッセージ送信
messages.post('/threads/:threadId/messages', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const threadId = parseInt(c.req.param('threadId'))

  const member = await c.env.DB.prepare(
    'SELECT tm.* FROM thread_members tm JOIN message_threads mt ON mt.id = tm.thread_id WHERE tm.thread_id = ? AND mt.school_id = ? AND tm.user_id = ?'
  ).bind(threadId, user.school_id || 1, user.id).first()
  if (!member) return c.json({ error: 'このトークのメンバーではありません' }, 403)

  if (!rateLimit(`message:${user.id}`, 120, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { content, file_url, file_type } = await c.req.json()
  if (!content && !file_url) return c.json({ error: '内容が必要です' }, 400)
  const contentErr = checkLen(content, 2000, 'メッセージ')
  if (contentErr) return c.json({ error: contentErr }, 400)
  if (!isValidFileUrl(file_url)) return c.json({ error: '添付ファイルが正しくありません' }, 400)
  if (file_url && !(await isOwnSchoolFileUrl(c.env.DB, file_url, user.school_id || 1))) return c.json({ error: '添付ファイルが正しくありません' }, 400)
  if (file_type && !['image', 'pdf'].includes(file_type)) return c.json({ error: '添付ファイルが正しくありません' }, 400)

  const result = await c.env.DB.prepare(
    'INSERT INTO messages (school_id, thread_id, sender_id, content, file_url, file_type) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(user.school_id || 1, threadId, user.id, content || '', file_url || null, file_type || null).run()

  // DB通知＋プッシュ通知（非同期・fire-and-forget）
  try {
    const thread = await c.env.DB.prepare('SELECT * FROM message_threads WHERE id = ?').bind(threadId).first<any>()
    const members = await c.env.DB.prepare(
      'SELECT user_id FROM thread_members WHERE thread_id = ? AND user_id != ?'
    ).bind(threadId, user.id).all<any>()
    if (members.results.length > 0) {
      const preview = (content || file_url || '').substring(0, 80)
      const notifTitle = (thread?.name || 'メッセージ') + ': ' + user.name
      const memberIds = members.results.map(m => m.user_id)
      c.env.DB.prepare(
        `INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES ${memberIds.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`
      ).bind(...memberIds.flatMap((uid: number) => [user.school_id || 1, uid, 'message:' + threadId, notifTitle, preview, user.id])).run().catch(() => {})
      if (vapidKey) {
        const placeholders = memberIds.map(() => '?').join(',')
        const pushRows = await c.env.DB.prepare(
          `SELECT user_id, push_subscription FROM notification_settings WHERE user_id IN (${placeholders}) AND push_enabled = 1 AND push_subscription IS NOT NULL AND push_subscription != ''`
        ).bind(...memberIds).all<any>()
        const pushPayload = JSON.stringify({ title: notifTitle, body: preview, type: 'message' })
        Promise.allSettled(pushRows.results.map((pu: any) => sendPushToRow(c.env.DB, pu, pushPayload))).catch(() => {})
      }
    }
  } catch {}

  cacheInvalidate('unread:'); cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
  return c.json({ success: true, message_id: result.meta.last_row_id })
})

// メッセージ取消（削除）
messages.delete('/threads/:threadId/messages/:messageId', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const threadId = parseInt(c.req.param('threadId'))
  const messageId = parseInt(c.req.param('messageId'))

  const msg = await c.env.DB.prepare('SELECT m.* FROM messages m JOIN message_threads mt ON mt.id = m.thread_id WHERE m.id = ? AND m.thread_id = ? AND mt.school_id = ?')
    .bind(messageId, threadId, user.school_id || 1).first<any>()
  if (!msg) return c.json({ error: '見つかりません' }, 404)

  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))

  if (msg.sender_id !== user.id && !isStaff) {
    return c.json({ error: '権限がありません' }, 403)
  }

  // 送信から一定時間経過してたら管理者のみ取消可能（24時間）
  const elapsed = Date.now() - new Date(msg.created_at).getTime()
  if (msg.sender_id === user.id && elapsed > 24 * 60 * 60 * 1000 && !isStaff) {
    return c.json({ error: '送信から24時間以上経過したメッセージは取消せません' }, 403)
  }

  await c.env.DB.prepare('UPDATE messages SET is_deleted = 1 WHERE id = ?').bind(messageId).run()
  return c.json({ success: true })
})

// メンバー管理
messages.post('/threads/:threadId/members', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))
  if (!isStaff) return c.json({ error: '権限がありません' }, 403)
  const threadId = parseInt(c.req.param('threadId'))

  const { user_id, action } = await c.req.json()
  if (!Number.isInteger(user_id) || user_id <= 0 || !['add', 'remove'].includes(action)) return c.json({ error: '入力が正しくありません' }, 400)
  const threadRow = await c.env.DB.prepare('SELECT id FROM message_threads WHERE id = ? AND school_id = ?').bind(threadId, user.school_id || 1).first<any>()
  if (!threadRow) return c.json({ error: '見つかりません' }, 404)
  if (action === 'add') {
    if (await hasCrossSchoolUserIds(c, user, [user_id], 'thread_member')) {
      return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
    }
    const targetRow = await c.env.DB.prepare('SELECT id FROM users WHERE id = ? AND school_id = ?').bind(user_id, user.school_id || 1).first<any>()
    if (!targetRow) return c.json({ error: 'ユーザーが見つかりません' }, 404)
    await c.env.DB.prepare('INSERT OR IGNORE INTO thread_members (thread_id, user_id) VALUES (?, ?)')
      .bind(threadId, user_id).run()
  } else if (action === 'remove') {
    await c.env.DB.prepare('DELETE FROM thread_members WHERE thread_id = ? AND user_id = ?')
      .bind(threadId, user_id).run()
  }
  return c.json({ success: true })
})

// 未読メッセージ件数
messages.get('/unread-count', async (c) => {
  await ensureTables(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const count = await cached(`unread:${user.id}`, 90_000, async () => {
    const result = await c.env.DB.prepare(`
      SELECT COUNT(*) as count FROM thread_members tm
      JOIN message_threads mt ON tm.thread_id = mt.id
      WHERE tm.user_id = ? AND mt.school_id = ? AND mt.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = mt.id AND m.is_deleted = 0 AND m.sender_id != tm.user_id AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id = m.id AND mr.user_id = ?))
    `).bind(user.id, user.school_id || 1, user.id).first<any>()
    return result?.count || 0
  })
  return c.json({ count })
})

// ユーザー一覧（メッセージ相手選択用）
messages.get('/users', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))

  let query = 'SELECT id, name, role, grade, class_num, club, committee FROM users WHERE school_id = ? AND id != ? AND COALESCE(is_active,1) = 1'
  const params: any[] = [user.school_id || 1, user.id]

  if (!isStaff) {
    const isCaptainRole = roles.some((r: string) => ['captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council'].includes(r))
    if (isCaptainRole) {
      query += " AND (role IN ('teacher', 'admin') OR id IN (SELECT user_id FROM user_roles WHERE role IN ('teacher', 'admin', 'captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council')))"
    } else {
      query += " AND (role IN ('teacher', 'admin') OR id IN (SELECT user_id FROM user_roles WHERE role IN ('teacher', 'admin')))"
    }
  }

  const users = await c.env.DB.prepare(query + ' ORDER BY name LIMIT 1000').bind(...params).all<any>()
  return c.json({ users: users.results })
})

// メンバー削除（個別）
messages.delete('/threads/:threadId/members/:userId', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))
  if (!isStaff) return c.json({ error: '権限がありません' }, 403)
  const threadId = parseInt(c.req.param('threadId'))
  const userId = parseInt(c.req.param('userId'))
  const delThread = await c.env.DB.prepare('SELECT id FROM message_threads WHERE id = ? AND school_id = ?').bind(threadId, user.school_id || 1).first<any>()
  if (!delThread) return c.json({ error: '見つかりません' }, 404)
  await c.env.DB.prepare('DELETE FROM thread_members WHERE thread_id = ? AND user_id = ?')
    .bind(threadId, userId).run()
  return c.json({ success: true })
})

export default messages
