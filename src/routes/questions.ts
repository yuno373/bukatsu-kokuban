import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import webpush from 'web-push'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, checkLen } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate } from '../cache'
import { sendPushToRow } from '../push'
import { hasCrossSchoolUserIds, CROSS_SCHOOL_ERROR } from '../cross-school-guard'

const vapidKey = process.env.VAPID_PUBLIC_KEY || ''
const vprKey = process.env.VAPID_PRIVATE_KEY || ''
const vsub = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
if (vapidKey && vprKey) webpush.setVapidDetails(vsub, vapidKey, vprKey)

type Bindings = { DB: any }
const questions = new Hono<{ Bindings: Bindings }>()

async function getUser(c: any) { return getAuthUser(c) }

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }

// 質問可能なターゲット一覧
questions.get('/targets', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const targets = await cached(`qtargets:${user.school_id || 1}:`, 300_000, async () => c.env.DB.prepare(`
    SELECT DISTINCT u.id, u.name, ur.role, u.club, u.committee
    FROM users u
    JOIN user_roles ur ON u.id = ur.user_id
    WHERE u.school_id = ? AND COALESCE(u.is_active,1) = 1 AND ur.role IN ('captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council')
    ORDER BY ur.role, u.name
  `).bind(user.school_id || 1).all<any>())

  return c.json({ targets: targets.results })
})

// 質問一覧（自分が対象のもの）
questions.get('/my', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const myQuestions = await c.env.DB.prepare(`
    SELECT q.*, u.name as asker_name
    FROM questions q
    JOIN users u ON q.asker_id = u.id
    WHERE q.school_id = ? AND q.target_id = ? AND (q.expires_at IS NULL OR q.expires_at > datetime("now"))
    ORDER BY q.created_at DESC LIMIT 50
  `).bind(user.school_id || 1, user.id).all<any>()

  return c.json({ questions: myQuestions.results })
})

// 自分が送った質問一覧
questions.get('/sent', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const sent = await c.env.DB.prepare(`
    SELECT q.*, u.name as target_name
    FROM questions q
    JOIN users u ON q.target_id = u.id
    WHERE q.school_id = ? AND q.asker_id = ? AND (q.expires_at IS NULL OR q.expires_at > datetime("now"))
    ORDER BY q.created_at DESC LIMIT 50
  `).bind(user.school_id || 1, user.id).all<any>()

  return c.json({ questions: sent.results })
})

// 全質問履歴（管理者・先生）
questions.get('/history', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!roles.some((r: string) => ['admin', 'teacher'].includes(r))) {
    return c.json({ error: '権限がありません' }, 403)
  }

  const allQ = await c.env.DB.prepare(`
    SELECT q.*, ua.name as asker_name, ut.name as target_name
    FROM questions q
    JOIN users ua ON q.asker_id = ua.id
    JOIN users ut ON q.target_id = ut.id
    WHERE q.school_id = ?
    ORDER BY q.created_at DESC
    LIMIT 100
  `).bind(user.school_id || 1).all<any>()

  return c.json({ questions: allQ.results })
})

// 質問投稿
questions.post('/', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  if (!rateLimit(`question:${user.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { target_id, content } = await c.req.json()
  if (!target_id || !content) return c.json({ error: '必要な情報が不足しています' }, 400)
  const contentErr = checkLen(content, 2000, '質問')
  if (contentErr) return c.json({ error: contentErr }, 400)

  if (await hasCrossSchoolUserIds(c, user, [target_id], 'question_target')) {
    return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
  }
  // 質問先は部長・委員長等の役職者のみ
  const target = await c.env.DB.prepare(
    `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
     WHERE u.id = ? AND u.school_id = ? AND ur.role IN ('captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council') LIMIT 1`
  ).bind(target_id, user.school_id || 1).first()
  if (!target) return c.json({ error: '質問先が見つかりません' }, 404)

  const expiresAt = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString()

  await c.env.DB.prepare(
    'INSERT INTO questions (school_id, asker_id, target_id, content, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(user.school_id || 1, user.id, target_id, content, expiresAt).run()

  return c.json({ success: true })
})

// 質問に回答
questions.put('/:id/answer', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const qId = parseInt(c.req.param('id'))
  const { answer } = await c.req.json()

  const q = await c.env.DB.prepare('SELECT * FROM questions WHERE id = ? AND school_id = ?').bind(qId, user.school_id || 1).first<any>()
  if (!q) return c.json({ error: '見つかりません' }, 404)

  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))

  if (q.target_id !== user.id && !roles.includes('admin')) {
    return c.json({ error: '回答権限がありません' }, 403)
  }
  const answerErr = checkLen(answer, 2000, '回答')
  if (!answer || answerErr) return c.json({ error: answerErr || '回答が必要です' }, 400)

  await c.env.DB.prepare(
    'UPDATE questions SET answer = ?, answered_at = datetime("now") WHERE id = ? AND school_id = ?'
  ).bind(answer, qId, user.school_id || 1).run()

  return c.json({ success: true })
})

// 相談一覧
questions.get('/consultations', async (c) => {
  await ensureConsultTable(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'teacher'].includes(r))

  let query: string
  let params: any[]

  if (isStaff) {
    // 匿名相談では生徒名・生徒IDを先生側レスポンスに含めない
    query = `SELECT c.id, c.teacher_id, c.content, c.reply, c.status, c.created_at, c.replied_at,
      COALESCE(c.is_anonymous, 0) as is_anonymous,
      CASE WHEN COALESCE(c.is_anonymous, 0) = 1 THEN NULL ELSE c.student_id END as student_id,
      CASE WHEN COALESCE(c.is_anonymous, 0) = 1 THEN NULL ELSE us.name END as student_name
      FROM consultations c JOIN users us ON c.student_id = us.id WHERE c.school_id = ? AND c.teacher_id = ? ORDER BY c.created_at DESC LIMIT 50`
    params = [user.school_id || 1, user.id]
  } else {
    query = `SELECT c.*, COALESCE(c.is_anonymous, 0) as is_anonymous, ut.name as teacher_name FROM consultations c JOIN users ut ON c.teacher_id = ut.id WHERE c.school_id = ? AND c.student_id = ? ORDER BY c.created_at DESC LIMIT 50`
    params = [user.school_id || 1, user.id]
  }

  const consultations = await c.env.DB.prepare(query).bind(...params).all<any>()
  return c.json({ consultations: consultations.results })
})

// 相談投稿
questions.post('/consultations', async (c) => {
  await ensureConsultTable(c.env.DB)
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  if (!rateLimit(`consult:${user.id}`, 20, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { teacher_id, content, is_anonymous } = await c.req.json()
  if (!teacher_id || !content) return c.json({ error: '必要な情報が不足しています' }, 400)
  const consultErr = checkLen(content, 3000, '相談内容')
  if (consultErr) return c.json({ error: consultErr }, 400)
  if (await hasCrossSchoolUserIds(c, user, [teacher_id], 'consultation_teacher')) {
    return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
  }
  // 相談先は先生・管理者のみ
  const teacher = await c.env.DB.prepare(
    `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
     WHERE u.id = ? AND u.school_id = ? AND COALESCE(u.is_active,1) = 1 AND ur.role IN ('admin', 'teacher') LIMIT 1`
  ).bind(teacher_id, user.school_id || 1).first()
  if (!teacher) return c.json({ error: '相談先の先生が見つかりません' }, 404)

  await c.env.DB.prepare(
    'INSERT INTO consultations (school_id, student_id, teacher_id, content, is_anonymous) VALUES (?, ?, ?, ?, ?)'
  ).bind(user.school_id || 1, user.id, teacher_id, content, is_anonymous ? 1 : 0).run()

  return c.json({ success: true })
})

// 相談に返答
questions.put('/consultations/:id/reply', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!roles.some((r: string) => ['admin', 'teacher'].includes(r))) {
    return c.json({ error: '権限がありません' }, 403)
  }

  const cId = parseInt(c.req.param('id'))
  const { reply } = await c.req.json()
  const replyErr = checkLen(reply, 3000, '回答')
  if (!reply || replyErr) return c.json({ error: replyErr || '回答が必要です' }, 400)
  const consultRow = await c.env.DB.prepare('SELECT teacher_id FROM consultations WHERE id = ? AND school_id = ?').bind(cId, user.school_id || 1).first<any>()
  if (!consultRow) return c.json({ error: '見つかりません' }, 404)
  if (!roles.includes('admin') && consultRow.teacher_id !== user.id) return c.json({ error: '権限がありません' }, 403)

  await c.env.DB.prepare(
    'UPDATE consultations SET reply = ?, replied_at = datetime("now"), status = "closed" WHERE id = ? AND school_id = ?'
  ).bind(reply, cId, user.school_id || 1).run()

  // 通知作成＋プッシュ
  try {
    const consult = await c.env.DB.prepare(
      'SELECT student_id FROM consultations WHERE id = ? AND school_id = ?'
    ).bind(cId, user.school_id || 1).first<any>()
    if (consult) {
      await c.env.DB.prepare(
        'INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(user.school_id || 1, consult.student_id, 'consultation:' + cId, '相談所から回答がありました', reply?.substring(0, 80) || '', user.id).run()
      if (vapidKey) {
        const pushRow = await c.env.DB.prepare(
          "SELECT user_id, push_subscription FROM notification_settings WHERE user_id = ? AND push_enabled = 1 AND push_subscription IS NOT NULL AND push_subscription != ''"
        ).bind(consult.student_id).first<any>()
        if (pushRow?.push_subscription) {
          const payload = JSON.stringify({ title: '相談所から回答があります', body: reply?.substring(0, 80) || '', type: 'normal' })
          sendPushToRow(c.env.DB, pushRow, payload).catch(() => {})
        }
      }
    }
  } catch {}

  return c.json({ success: true })
})

export default questions

let _consultTableReady: Promise<void> | null = null
function ensureConsultTable(db: any): Promise<void> {
  if (!_consultTableReady) {
    _consultTableReady = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS consultations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER DEFAULT 1,
        student_id INTEGER NOT NULL,
        teacher_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        reply TEXT,
        status TEXT DEFAULT 'open',
        is_anonymous INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        replied_at DATETIME
      )`).run()
      // 既存DBに匿名フラグ列を追加（既にあればエラーになるので無視）
      await db.prepare('ALTER TABLE consultations ADD COLUMN is_anonymous INTEGER DEFAULT 0').run().catch(() => {})
    })().catch((e) => { _consultTableReady = null; throw e })
  }
  return _consultTableReady
}
