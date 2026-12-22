// 運営管理者（super admin）専用の管理システム
// 学校の作成・編集・停止と概況数値だけを扱う。学校内の投稿・相談・メッセージ等の
// 内容には一切アクセスできない設計（信頼のため）。学校内アカウントは各学校の
// 管理者・先生が作る。運営は学校と、その学校の最初の管理者アカウントだけを発行する。
import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { hashPassword, verifyPassword, needsRehash, weakPasswordReason } from '../password'
import { hashSessionId, clientIp, rateLimit, RATE_LIMIT_ERROR, checkLen, loginLockRemainingMinutes, recordLoginFailure, recordLoginSuccess, isValidPushEndpoint } from '../security'
import type { LoginGuardRule } from '../security'
import { ensureSchools, parseStringList, DEFAULT_CLUBS, DEFAULT_COMMITTEES, invalidateSchoolCache } from '../school'
import { cacheInvalidate, invalidateAuthUser } from '../cache'
import { deleteSchoolData, deletionScheduledAt, DELETION_GRACE_DAYS } from '../school-deletion'
import { runDiagnostics, getLatestDiagnostics, getDiagnosticsHistory } from '../diagnostics'
import {
  exportSchoolBackup, usersCsv, backupFilename, listStoredBackups, createStoredBackup,
  loadStoredBackup, deleteStoredBackup, restoreSchoolBackup, validateBackup, BACKUP_RETENTION,
} from '../backup'
import { getUsage } from '../usage'
import { listCrossSchoolBlocks, countCrossSchoolBlocks24h } from '../cross-school-guard'
import {
  listOperatorThreads, listSchoolOperatorMessages, markReadByOperator,
  insertOperatorMessage, notifySchoolAdminsOfMessage,
} from '../operator-messages'
import {
  listOpinionThreads, listOpinionThread, markOpinionReadByOperator,
  insertOpinionMessage, notifyUserOfOpinionReply,
} from '../opinion-box'
import { listAllNotices, insertNotice, deleteNotice, notifySchoolsOfNotice } from '../operator-notices'

type Bindings = { DB: any; R2: any }
const ops = new Hono<{ Bindings: Bindings }>()

const RESERVED_CODES = ['ops', 'api', 'static', 's', 'admin', 'login', 'register', 'health', 'sw', 'manifest', 'icons']
const ADMIN_SETTING_DEFAULTS: Record<string, string> = {
  teacher_can_users: 'false', teacher_can_posts: 'true', teacher_can_bulk: 'false',
  notif_self_default: 'true', allow_changes_until: '', show_system_status: 'false',
}

function generateSessionId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32))).map((b) => b.toString(16).padStart(2, '0')).join('')
}

function isLocalHost(c: any): boolean {
  if (process.env.RENDER) return false
  const host = (c.req.header('host') || '').toLowerCase()
  return /^localhost(:\d+)?$/.test(host) || /^127\.0\.0\.1(:\d+)?$/.test(host)
}

async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder()
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ])
  const va = new Uint8Array(ha), vb = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i]
  return diff === 0
}

async function getOperator(c: any): Promise<any | null> {
  const sid = getCookie(c, 'ops_session')
  if (!sid || !c.env.DB) return null
  await ensureSchools(c.env.DB)
  const row = await c.env.DB.prepare(
    `SELECT o.id, o.username, o.name FROM operator_sessions s JOIN operators o ON o.id = s.operator_id
     WHERE s.id = ? AND s.expires_at > datetime("now")`
  ).bind(await hashSessionId(sid)).first<any>().catch(() => null)
  return row || null
}

async function opsAudit(db: any, operator: any, action: string, detail: string) {
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS ops_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operator_id INTEGER, operator_name TEXT, action TEXT NOT NULL, detail TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`).run()
    await db.prepare('INSERT INTO ops_audit_logs (operator_id, operator_name, action, detail) VALUES (?, ?, ?, ?)')
      .bind(operator?.id ?? null, operator?.name || operator?.username || null, action, String(detail).slice(0, 500)).run()
  } catch {}
}

async function seedSchoolSettings(db: any, schoolId: number) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS admin_settings (
    key TEXT, value TEXT NOT NULL DEFAULT '', school_id INTEGER DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run().catch(() => {})
  for (const [k, v] of Object.entries(ADMIN_SETTING_DEFAULTS)) {
    const existing = await db.prepare('SELECT key FROM admin_settings WHERE school_id = ? AND key = ?').bind(schoolId, k).first().catch(() => null)
    if (!existing) {
      await db.prepare('INSERT INTO admin_settings (school_id, key, value) VALUES (?, ?, ?)').bind(schoolId, k, v).run().catch(() => {})
    }
  }
}

// 学校管理者アカウントの発行（既存ならパスワード再発行＋管理者ロール付与）
async function issueSchoolAdmin(db: any, schoolId: number, username: string, password: string, name?: string) {
  const hash = await hashPassword(password)
  const existing = await db.prepare('SELECT id FROM users WHERE school_id = ? AND (username = ? OR login_id = ?)')
    .bind(schoolId, username, username).first<any>()
  let userId: number
  if (existing) {
    userId = existing.id
    await db.prepare('UPDATE users SET password_hash = ?, role = ?, is_active = 1, must_change_password = 1 WHERE id = ?')
      .bind(hash, 'admin', userId).run()
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run().catch(() => {})
  } else {
    const result = await db.prepare(
      `INSERT INTO users (school_id, username, login_id, password_hash, role, name, first_login, must_change_password)
       VALUES (?, ?, ?, ?, 'admin', ?, 1, 1)`
    ).bind(schoolId, username, username, hash, name || '管理者').run()
    userId = result.meta.last_row_id
  }
  await db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').bind(userId, 'admin').run()
  invalidateAuthUser(userId)
  return { userId, reissued: !!existing }
}

function validateSchoolInput(body: any, partial = false): string | null {
  if (!partial || body.name !== undefined) {
    if (!body.name || String(body.name).trim().length > 50) return '学校名を50文字以内で入力してください'
  }
  if (!partial || body.code !== undefined) {
    const code = String(body.code || '').trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(code)) return '学校コードは半角英数字とハイフンで2〜31文字にしてください'
    if (RESERVED_CODES.includes(code)) return 'その学校コードは使えません'
  }
  for (const [v, max, label] of [[body.clubs, 2000, '部活動'], [body.committees, 2000, '委員会']] as const) {
    const err = checkLen(v, max, label)
    if (err) return err
  }
  if (body.latitude !== undefined && body.latitude !== null && body.latitude !== '' &&
      (!Number.isFinite(Number(body.latitude)) || Number(body.latitude) < -90 || Number(body.latitude) > 90)) return '緯度が正しくありません'
  if (body.longitude !== undefined && body.longitude !== null && body.longitude !== '' &&
      (!Number.isFinite(Number(body.longitude)) || Number(body.longitude) < -180 || Number(body.longitude) > 180)) return '経度が正しくありません'
  return null
}

function listFromInput(v: any, fallback: string[]): string[] {
  if (Array.isArray(v)) return parseStringList(v, fallback)
  if (typeof v === 'string' && v.trim()) {
    return parseStringList(v.split(/[\n、,]/).map((s: string) => s.trim()).filter(Boolean), fallback)
  }
  return fallback
}

// ---- 認証 ----
ops.get('/me', async (c) => {
  await ensureSchools(c.env.DB)
  const count = await c.env.DB.prepare('SELECT COUNT(*) as cnt FROM operators').first<any>().catch(() => ({ cnt: 0 }))
  const operator = await getOperator(c)
  return c.json({
    operator: operator ? { id: operator.id, username: operator.username, name: operator.name } : null,
    setup_required: (count?.cnt || 0) === 0,
    setup_key_required: !!process.env.OPERATOR_SETUP_KEY,
  })
})

ops.post('/setup', async (c) => {
  if (!rateLimit(`ops-setup:${clientIp(c)}`, 5, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  await ensureSchools(c.env.DB)
  const body = await c.req.json().catch(() => ({}))
  const setupKey = process.env.OPERATOR_SETUP_KEY || ''
  if (setupKey) {
    if (!(await timingSafeEqualStr(String(body.setup_key || ''), setupKey))) return c.json({ error: 'セットアップキーが違います' }, 403)
  } else if (!isLocalHost(c)) {
    return c.json({ error: '先にRenderの環境変数 OPERATOR_SETUP_KEY を設定してください' }, 403)
  }
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  if (!username || username.length > 50 || /\s/.test(username)) return c.json({ error: 'ユーザー名が正しくありません' }, 400)
  if (password.length < 10 || password.length > 200) return c.json({ error: 'パスワードは10文字以上にしてください' }, 400)
  const weakOps = weakPasswordReason(password); if (weakOps) return c.json({ error: weakOps }, 400)
  const hash = await hashPassword(password)
  const result = await c.env.DB.prepare(
    'INSERT INTO operators (username, password_hash, name) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM operators)'
  ).bind(username, hash, String(body.name || '運営管理者').slice(0, 50)).run()
  if (!result.meta?.changes) return c.json({ error: 'すでに初期設定が完了しています' }, 400)
  await opsAudit(c.env.DB, { id: result.meta.last_row_id, username }, 'operator_setup', username)
  return c.json({ success: true })
})

ops.post('/login', async (c) => {
  await ensureSchools(c.env.DB)
  const body = await c.req.json().catch(() => ({}))
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  const ip = clientIp(c)
  const opsAcctKey = `ops-acct:${username}`
  const guardRules: LoginGuardRule[] = [
    { key: opsAcctKey, threshold: 5, baseLockMinutes: 15, maxLockMinutes: 240 },
    { key: `ops-ipacct:${ip}:${username}`, threshold: 5, baseLockMinutes: 15, maxLockMinutes: 240 },
    { key: `ops-ip:${ip}`, threshold: 20, baseLockMinutes: 15, maxLockMinutes: 120 },
  ]
  const remaining = loginLockRemainingMinutes(guardRules)
  if (remaining > 0) {
    return c.json({ error: `ログインがロックされました。${remaining}分後にお試しください` }, 429)
  }
  const operator = await c.env.DB.prepare('SELECT * FROM operators WHERE username = ?').bind(username).first<any>().catch(() => null)
  const valid = operator
    ? await verifyPassword(password, operator.password_hash || '')
    : await verifyPassword(password, 'pbkdf2$600000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=').catch(() => false)
  if (!operator || !valid) {
    const locked = recordLoginFailure(guardRules)
    if (locked.includes(opsAcctKey)) {
      await opsAudit(c.env.DB, operator || { name: username }, 'operator_login_locked',
        `${username} の運営ログインが失敗の繰り返しでロックされました（IP:${ip}）`)
    }
    return c.json({ error: 'ユーザー名またはパスワードが違います' }, 401)
  }
  if (needsRehash(operator.password_hash || '')) {
    const upgraded = await hashPassword(password)
    await c.env.DB.prepare('UPDATE operators SET password_hash = ? WHERE id = ?').bind(upgraded, operator.id).run().catch(() => {})
  }
  recordLoginSuccess([opsAcctKey, `ops-ipacct:${ip}:${username}`], [`ops-ip:${ip}`])
  await opsAudit(c.env.DB, operator, 'operator_login', `${username} が運営ログインしました（IP:${ip}）`)
  const sid = generateSessionId()
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  await c.env.DB.prepare('INSERT INTO operator_sessions (id, operator_id, expires_at) VALUES (?, ?, ?)')
    .bind(await hashSessionId(sid), operator.id, expiresAt).run()
  setCookie(c, 'ops_session', sid, {
    httpOnly: true, secure: !isLocalHost(c), sameSite: 'Lax', maxAge: 7 * 24 * 60 * 60, path: '/',
  })
  return c.json({ success: true, operator: { id: operator.id, username: operator.username, name: operator.name } })
})

ops.post('/password', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-password:${operator.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const current = String(body.current_password || '')
  const next = String(body.new_password || '')
  if (next.length < 10 || next.length > 200) return c.json({ error: '新しいパスワードは10文字以上にしてください' }, 400)
  const weak = weakPasswordReason(next); if (weak) return c.json({ error: weak }, 400)
  if (next === current) return c.json({ error: '今のパスワードと同じものは使えません' }, 400)
  const row = await c.env.DB.prepare('SELECT password_hash FROM operators WHERE id = ?').bind(operator.id).first<any>().catch(() => null)
  if (!row || !(await verifyPassword(current, row.password_hash || ''))) {
    return c.json({ error: '今のパスワードが違います' }, 401)
  }
  await c.env.DB.prepare('UPDATE operators SET password_hash = ? WHERE id = ?')
    .bind(await hashPassword(next), operator.id).run()
  const sid = getCookie(c, 'ops_session')
  await c.env.DB.prepare('DELETE FROM operator_sessions WHERE operator_id = ? AND id != ?')
    .bind(operator.id, sid ? await hashSessionId(sid) : '').run().catch(() => {})
  await opsAudit(c.env.DB, operator, 'operator_password_change', '運営パスワードを変更しました（他の端末はログアウト）')
  return c.json({ success: true })
})

ops.post('/logout', async (c) => {
  const sid = getCookie(c, 'ops_session')
  if (sid && c.env.DB) {
    await c.env.DB.prepare('DELETE FROM operator_sessions WHERE id = ?').bind(await hashSessionId(sid)).run().catch(() => {})
  }
  deleteCookie(c, 'ops_session', { path: '/' })
  return c.json({ success: true })
})

// ---- 学校管理（概況数値のみ。学校内コンテンツは返さない） ----
ops.get('/schools', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  // 集計（users/posts 参照）が失敗しても学校一覧自体は返し、画面で
  // 「集計を取得できません」と分かるようにする（読み込み中のまま固まらせない）。
  let rows: any
  let statsError = false
  try {
    rows = await c.env.DB.prepare(`
      SELECT s.*,
        (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id) as user_count,
        (SELECT COUNT(*) FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.school_id = s.id AND ur.role = 'student') as student_count,
        (SELECT COUNT(*) FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.school_id = s.id AND ur.role IN ('teacher','admin','sub_admin')) as staff_count,
        (SELECT COUNT(*) FROM posts p WHERE p.school_id = s.id) as post_count,
        (SELECT MAX(p.created_at) FROM posts p WHERE p.school_id = s.id) as last_post_at
      FROM schools s ORDER BY s.id ASC
    `).all<any>()
  } catch (e) {
    console.error('[ops] 学校一覧の集計に失敗しました', e)
    statsError = true
    try {
      rows = await c.env.DB.prepare('SELECT * FROM schools ORDER BY id ASC').all<any>()
    } catch (e2) {
      console.error('[ops] 学校一覧の取得に失敗しました', e2)
      return c.json({ error: '学校一覧を取得できませんでした。少し待ってから再読み込みしてください', schools: [], stats_error: true }, 500)
    }
  }
  const schools = (rows.results || []).map((r: any) => ({
    id: r.id, code: r.code, name: r.name, status: r.status,
    clubs: parseStringList(r.clubs_json, DEFAULT_CLUBS),
    committees: parseStringList(r.committees_json, DEFAULT_COMMITTEES),
    latitude: r.latitude, longitude: r.longitude,
    jma_pref_code: r.jma_pref_code, jma_area_code: r.jma_area_code,
    user_count: r.user_count || 0, student_count: r.student_count || 0,
    staff_count: r.staff_count || 0, post_count: r.post_count || 0,
    last_post_at: r.last_post_at || null, created_at: r.created_at,
    suspended_at: r.suspended_at || null,
    // 解約（停止）から15日後にデータ削除予定。再開すれば取り消される
    delete_scheduled_at: r.status === 'suspended' ? deletionScheduledAt(r.suspended_at) : null,
    deletion_grace_days: DELETION_GRACE_DAYS,
    url_path: `/s/${r.code}`,
  }))
  return c.json({ schools, stats_error: statsError })
})

ops.post('/schools', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-school-create:${operator.id}`, 20, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const err = validateSchoolInput(body)
  if (err) return c.json({ error: err }, 400)
  const code = String(body.code).trim().toLowerCase()
  const adminUsername = String(body.admin_username || '').trim()
  const adminPassword = String(body.admin_password || '')
  if (!adminUsername || adminUsername.length > 50 || /\s/.test(adminUsername)) return c.json({ error: '学校管理者のログインIDが正しくありません' }, 400)
  if (adminPassword.length < 8 || adminPassword.length > 200) return c.json({ error: '学校管理者の初期パスワードは8文字以上にしてください' }, 400)
  const existing = await c.env.DB.prepare('SELECT id FROM schools WHERE code = ?').bind(code).first<any>()
  if (existing) return c.json({ error: 'その学校コードは既に使われています' }, 400)

  const clubs = listFromInput(body.clubs, DEFAULT_CLUBS)
  const committees = listFromInput(body.committees, DEFAULT_COMMITTEES)
  const result = await c.env.DB.prepare(
    `INSERT INTO schools (code, name, status, clubs_json, committees_json, latitude, longitude, jma_pref_code, jma_area_code)
     VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?)`
  ).bind(
    code, String(body.name).trim(), JSON.stringify(clubs), JSON.stringify(committees),
    body.latitude === '' || body.latitude == null ? null : Number(body.latitude),
    body.longitude === '' || body.longitude == null ? null : Number(body.longitude),
    String(body.jma_pref_code || '110000').slice(0, 10), String(body.jma_area_code || '110010').slice(0, 10),
  ).run()
  const schoolId = result.meta.last_row_id
  let admin: { userId: number; reissued: boolean }
  try {
    await seedSchoolSettings(c.env.DB, schoolId)
    admin = await issueSchoolAdmin(c.env.DB, schoolId, adminUsername, adminPassword, String(body.admin_name || '管理者').slice(0, 50))
  } catch (e) {
    // 管理者発行まで完了しなかった学校は残さない（管理者のいない学校が
    // 一覧に残り、同じ学校コードで作り直せなくなるため）。
    // 今作ったばかりの学校なので、その学校分だけ消して元に戻す。
    console.error('[ops] school create failed, rolling back school', schoolId, e)
    const db = c.env.DB
    await db.prepare('DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE school_id = ?)').bind(schoolId).run().catch(() => {})
    await db.prepare('DELETE FROM users WHERE school_id = ?').bind(schoolId).run().catch(() => {})
    await db.prepare('DELETE FROM admin_settings WHERE school_id = ?').bind(schoolId).run().catch(() => {})
    await db.prepare('DELETE FROM schools WHERE id = ?').bind(schoolId).run().catch(() => {})
    invalidateSchoolCache()
    return c.json({ error: '学校を作成できませんでした。時間をおいて再度お試しください' }, 500)
  }
  invalidateSchoolCache()
  await opsAudit(c.env.DB, operator, 'school_create', `${body.name} (${code}) 管理者:${adminUsername}`)
  return c.json({ success: true, school_id: schoolId, code, url_path: `/s/${code}`, admin_user_id: admin.userId })
})

ops.put('/schools/:id', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-school-update:${operator.id}`, 60, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const id = parseInt(c.req.param('id'))
  const school = await c.env.DB.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>()
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  const body = await c.req.json().catch(() => ({}))
  const err = validateSchoolInput(body, true)
  if (err) return c.json({ error: err }, 400)
  const fields: string[] = ['updated_at = datetime("now")']
  const params: any[] = []
  if (body.name !== undefined) { fields.push('name = ?'); params.push(String(body.name).trim()) }
  if (body.clubs !== undefined) { fields.push('clubs_json = ?'); params.push(JSON.stringify(listFromInput(body.clubs, DEFAULT_CLUBS))) }
  if (body.committees !== undefined) { fields.push('committees_json = ?'); params.push(JSON.stringify(listFromInput(body.committees, DEFAULT_COMMITTEES))) }
  if (body.latitude !== undefined) { fields.push('latitude = ?'); params.push(body.latitude === '' || body.latitude === null ? null : Number(body.latitude)) }
  if (body.longitude !== undefined) { fields.push('longitude = ?'); params.push(body.longitude === '' || body.longitude === null ? null : Number(body.longitude)) }
  if (body.jma_pref_code !== undefined) { fields.push('jma_pref_code = ?'); params.push(String(body.jma_pref_code).slice(0, 10)) }
  if (body.jma_area_code !== undefined) { fields.push('jma_area_code = ?'); params.push(String(body.jma_area_code).slice(0, 10)) }
  params.push(id)
  await c.env.DB.prepare(`UPDATE schools SET ${fields.join(', ')} WHERE id = ?`).bind(...params).run()
  invalidateSchoolCache()
  await opsAudit(c.env.DB, operator, 'school_update', `${school.name} (${school.code})`)
  return c.json({ success: true })
})

ops.post('/schools/:id/status', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-school-status:${operator.id}`, 60, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const id = parseInt(c.req.param('id'))
  const { status } = await c.req.json().catch(() => ({}))
  if (!['active', 'suspended'].includes(status)) return c.json({ error: '状態が正しくありません' }, 400)
  const school = await c.env.DB.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>()
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  if (school.status === 'deleting') return c.json({ error: 'この学校はデータ削除中のため状態を変更できません' }, 409)
  if (status === 'suspended') {
    // 停止日時を記録する（既に停止中なら最初の停止日時を維持し、削除期限を延ばさない）。
    // 停止から15日経過で学校データが自動削除される。再開すれば取り消される。
    await c.env.DB.prepare(
      `UPDATE schools SET status = 'suspended',
         suspended_at = COALESCE(suspended_at, datetime('now')), updated_at = datetime('now')
       WHERE id = ? AND status IN ('active', 'suspended')`
    ).bind(id).run()
  } else {
    await c.env.DB.prepare(
      `UPDATE schools SET status = 'active', suspended_at = NULL, updated_at = datetime('now')
       WHERE id = ? AND status IN ('active', 'suspended')`
    ).bind(id).run()
  }
  invalidateSchoolCache()
  cacheInvalidate('auth:')
  await opsAudit(c.env.DB, operator, status === 'suspended' ? 'school_suspend' : 'school_activate', `${school.name} (${school.code})`)
  const after = await c.env.DB.prepare('SELECT status, suspended_at FROM schools WHERE id = ?').bind(id).first<any>().catch(() => null)
  return c.json({
    success: true, status,
    suspended_at: after?.suspended_at || null,
    delete_scheduled_at: status === 'suspended' ? deletionScheduledAt(after?.suspended_at) : null,
  })
})

// 学校データの手動削除（停止中の学校のみ。学校コード入力の確認付きで、元に戻せない）
ops.post('/schools/:id/delete', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-school-delete:${operator.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const id = parseInt(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const school = await c.env.DB.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>()
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  if (school.status !== 'suspended') return c.json({ error: '停止中の学校だけ削除できます。先に学校を停止してください' }, 400)
  if (String(body.confirm_code || '').trim().toLowerCase() !== school.code) {
    return c.json({ error: '確認のため学校コードを正しく入力してください' }, 400)
  }
  try {
    const result = await deleteSchoolData(c.env.DB, c.env.R2, id, { actor: operator })
    if (!result) return c.json({ error: '削除できませんでした（状態が変わった可能性があります）' }, 409)
    return c.json({ success: true, deleted: result })
  } catch (e: any) {
    console.error('[ops] school delete failed', e)
    return c.json({ error: '削除に失敗しました。時間をおいて再度お試しください' }, 500)
  }
})

ops.post('/schools/:id/admin', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-admin-issue:${operator.id}`, 20, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const id = parseInt(c.req.param('id'))
  const school = await c.env.DB.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>()
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  const body = await c.req.json().catch(() => ({}))
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  if (!username || username.length > 50 || /\s/.test(username)) return c.json({ error: 'ログインIDが正しくありません' }, 400)
  if (password.length < 8 || password.length > 200) return c.json({ error: '初期パスワードは8文字以上にしてください' }, 400)
  const admin = await issueSchoolAdmin(c.env.DB, id, username, password, String(body.name || '管理者').slice(0, 50))
  await opsAudit(c.env.DB, operator, admin.reissued ? 'school_admin_reissue' : 'school_admin_issue',
    `${school.name} (${school.code}) 管理者:${username}`)
  return c.json({ success: true, reissued: admin.reissued })
})

ops.get('/audit', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  try {
    const rows = await c.env.DB.prepare(
      'SELECT operator_name, action, detail, created_at FROM ops_audit_logs ORDER BY id DESC LIMIT 100'
    ).all<any>().catch(() => ({ results: [] }))
    const opsLogs = (rows.results || []).map((l: any) => ({ ...l, source: 'ops' }))
    // 学校内の先生パスワード変更だけを学校名付きで運営にも見せる。
    // 投稿・相談・メッセージ等の内容は一切含めない（事実と当事者名・日時だけ）。
    let pwLogs: any[] = []
    try {
      const pw = await c.env.DB.prepare(
        `SELECT a.actor_name, a.target_name, a.created_at, s.name as school_name, s.code as school_code
         FROM audit_logs a LEFT JOIN schools s ON s.id = a.school_id
         WHERE a.action = 'user_password_change'
         ORDER BY a.created_at DESC, a.id DESC LIMIT 100`
      ).all<any>()
      pwLogs = (pw.results || []).map((l: any) => ({
        source: 'school',
        action: 'teacher_password_change',
        operator_name: l.actor_name || '-',
        school_name: l.school_name || '',
        school_code: l.school_code || '',
        detail: `${l.school_name || '学校'}：${l.actor_name || '?'}先生が${l.target_name || '?'}先生のパスワードを変更しました`,
        created_at: l.created_at,
      }))
    } catch {}
    const logs = [...opsLogs, ...pwLogs]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 200)
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
    const pwChange24h = pwLogs.filter((l) => String(l.created_at || '') >= dayAgo).length
    return c.json({ logs, teacher_password_change_24h: pwChange24h })
  } catch { return c.json({ logs: [], teacher_password_change_24h: 0 }) }
})

// ---- 全自動システム診断（毎日朝6時に自動実行され、結果がここに自動報告される） ----
ops.get('/diagnostics', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const latest = await getLatestDiagnostics(c.env.DB)
  const history = await getDiagnosticsHistory(c.env.DB, 14)
  // バッジ用: 直近の診断が警告・異常なら件数を出す
  const alertCount = latest && latest.status !== 'ok'
    ? (latest.report?.summary?.warn || 0) + (latest.report?.summary?.error || 0) : 0
  return c.json({ latest, history, alert_count: alertCount })
})

// 補助用の手動実行（通常は朝6時に自動実行・自動報告される）
ops.post('/diagnostics/run', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-diag-run:${operator.id}`, 6, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const report = await runDiagnostics(c.env.DB, 'manual')
  if (!report) return c.json({ error: '診断を実行できませんでした' }, 500)
  await opsAudit(c.env.DB, operator, 'diagnostic_manual_run',
    `手動診断: ${report.status}（全${report.summary.schools}校）`)
  return c.json({ success: true, report })
})

// 運営管理者の端末へのプッシュ通知登録（異常・警告の自動通知用）
ops.post('/push-subscribe', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-push-sub:${operator.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const sub = body.subscription
  if (!sub || typeof sub.endpoint !== 'string' || !isValidPushEndpoint(sub.endpoint) || sub.endpoint.length > 1000) {
    return c.json({ error: '通知登録情報が正しくありません' }, 400)
  }
  await c.env.DB.prepare(`CREATE TABLE IF NOT EXISTS operator_push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER NOT NULL,
    endpoint TEXT UNIQUE NOT NULL,
    subscription TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run()
  await c.env.DB.prepare(
    `INSERT INTO operator_push_subscriptions (operator_id, endpoint, subscription) VALUES (?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET operator_id = excluded.operator_id, subscription = excluded.subscription`
  ).bind(operator.id, sub.endpoint, JSON.stringify(sub).slice(0, 4000)).run()
  return c.json({ success: true })
})


// ---- D1 / R2 使用量（運営専用。画面を開いた時と更新ボタン時だけ取得する） ----
ops.get('/usage', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`ops-usage:${operator.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const usage = await getUsage(c.env.DB, c.env.R2)
  return c.json(usage)
})

// ---- 他校アクセス遮断履歴（運営専用） ----
ops.get('/cross-school-blocks', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const blocks = await listCrossSchoolBlocks(c.env.DB, 100)
  const count24h = await countCrossSchoolBlocks24h(c.env.DB)
  return c.json({ blocks, count_24h: count24h })
})

// ---- 学校ごとのバックアップ ----
// 運営は学校単位で取得・復元できるが、通常画面では中身を表示しない。
// ファイルとしてダウンロードする操作は運営ログに記録する。
async function opsSchool(c: any): Promise<{ operator: any; school: any } | null> {
  const operator = await getOperator(c)
  if (!operator) return null
  const school = await c.env.DB.prepare('SELECT * FROM schools WHERE id = ?')
    .bind(parseInt(c.req.param('id'))).first<any>().catch(() => null)
  if (!school) return { operator, school: null }
  return { operator, school }
}

function opsBackupDownload(c: any, text: string, filename: string, contentType: string) {
  return c.body(text, 200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
}

ops.get('/schools/:id/backups', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  const backups = await listStoredBackups(c.env.DB, ctx.school.id)
  return c.json({ backups, retention: BACKUP_RETENTION })
})

ops.post('/schools/:id/backups', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  if (!rateLimit(`ops-backup-create:${ctx.operator.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  if (!c.env.R2) return c.json({ error: 'ファイルストレージに接続できません' }, 500)
  const meta = await createStoredBackup(c.env.DB, c.env.R2, ctx.school.id,
    { trigger: 'manual', createdBy: ctx.operator.name || ctx.operator.username })
  await opsAudit(c.env.DB, ctx.operator, 'backup_create',
    `${ctx.school.name} (${ctx.school.code}) のバックアップを作成しました（ユーザー${meta?.counts.users || 0}人）`)
  return c.json({ success: true, backup: meta })
})

// 今の状態をファイルで取得（JSON=全データ / CSV=利用者一覧）。中身は画面に出さない
ops.get('/schools/:id/backup/export', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  if (!rateLimit(`ops-backup-export:${ctx.operator.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const format = c.req.query('format') === 'csv' ? 'csv' : 'json'
  const backup = await exportSchoolBackup(c.env.DB, ctx.school.id)
  await opsAudit(c.env.DB, ctx.operator, 'backup_export',
    `${ctx.school.name} (${ctx.school.code}) のバックアップをダウンロードしました（${format.toUpperCase()}、ユーザー${backup.counts.users || 0}人）`)
  if (format === 'csv') {
    return opsBackupDownload(c, usersCsv(backup), backupFilename(backup.school.code, 'csv'), 'text/csv; charset=utf-8')
  }
  return opsBackupDownload(c, JSON.stringify(backup, null, 2),
    backupFilename(backup.school.code, 'json'), 'application/json; charset=utf-8')
})

ops.get('/schools/:id/backups/:backupId/download', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  if (!rateLimit(`ops-backup-download:${ctx.operator.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const loaded = await loadStoredBackup(c.env.DB, c.env.R2, ctx.school.id, parseInt(c.req.param('backupId')))
  if (!loaded) return c.json({ error: 'バックアップが見つかりません' }, 404)
  await opsAudit(c.env.DB, ctx.operator, 'backup_export',
    `${ctx.school.name} (${ctx.school.code}) の保存済みバックアップ（${loaded.meta.created_at}）をダウンロードしました`)
  return opsBackupDownload(c, JSON.stringify(loaded.backup, null, 2),
    backupFilename(loaded.backup.school.code, 'json', new Date(loaded.meta.created_at.replace(' ', 'T') + 'Z')),
    'application/json; charset=utf-8')
})

ops.delete('/schools/:id/backups/:backupId', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  if (!rateLimit(`ops-backup-delete:${ctx.operator.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const ok = await deleteStoredBackup(c.env.DB, c.env.R2, ctx.school.id, parseInt(c.req.param('backupId')))
  if (!ok) return c.json({ error: 'バックアップが見つかりません' }, 404)
  await opsAudit(c.env.DB, ctx.operator, 'backup_delete',
    `${ctx.school.name} (${ctx.school.code}) の保存済みバックアップを削除しました`)
  return c.json({ success: true })
})

ops.post('/schools/:id/backups/:backupId/restore', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  if (!rateLimit(`ops-backup-restore:${ctx.operator.id}`, 5, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  if (String(body.confirm_code || '').trim().toLowerCase() !== ctx.school.code) {
    return c.json({ error: '確認のため学校コードを正しく入力してください' }, 400)
  }
  const loaded = await loadStoredBackup(c.env.DB, c.env.R2, ctx.school.id, parseInt(c.req.param('backupId')))
  if (!loaded) return c.json({ error: 'バックアップが見つかりません' }, 404)
  try {
    const result = await restoreSchoolBackup(c.env.DB, ctx.school.id, loaded.backup)
    await opsAudit(c.env.DB, ctx.operator, 'backup_restore',
      `${ctx.school.name} (${ctx.school.code}) を保存済みバックアップ（${loaded.meta.created_at}）から復元しました（ユーザー${result.counts.users || 0}人）`)
    return c.json({ success: true, restored: result })
  } catch (e: any) {
    console.error('[ops backup] restore failed', e)
    return c.json({ error: e?.message || '復元に失敗しました' }, 400)
  }
})

ops.post('/schools/:id/backup/restore', async (c) => {
  const ctx = await opsSchool(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school) return c.json({ error: '学校が見つかりません' }, 404)
  if (!rateLimit(`ops-backup-restore:${ctx.operator.id}`, 5, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  if (String(body.confirm_code || '').trim().toLowerCase() !== ctx.school.code) {
    return c.json({ error: '確認のため学校コードを正しく入力してください' }, 400)
  }
  const err = validateBackup(body.backup, ctx.school.code)
  if (err) return c.json({ error: err }, 400)
  try {
    const result = await restoreSchoolBackup(c.env.DB, ctx.school.id, body.backup)
    await opsAudit(c.env.DB, ctx.operator, 'backup_restore',
      `${ctx.school.name} (${ctx.school.code}) をアップロードしたバックアップから復元しました（ユーザー${result.counts.users || 0}人）`)
    return c.json({ success: true, restored: result })
  } catch (e: any) {
    console.error('[ops backup] restore failed', e)
    return c.json({ error: e?.message || '復元に失敗しました' }, 400)
  }
})


// ---- 学校管理者との直接メッセージ（運営者のみ。学校ごとに分離）----
ops.get('/messages', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const threads = await listOperatorThreads(c.env.DB)
  return c.json({ threads, unread_total: threads.reduce((n: number, t: any) => n + (t.unread || 0), 0) })
})

ops.get('/schools/:id/messages', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const schoolId = Number(c.req.param('id'))
  if (!Number.isInteger(schoolId) || schoolId <= 0) return c.json({ error: '学校が見つかりません' }, 404)
  const school = await c.env.DB.prepare('SELECT id, code, name, status FROM schools WHERE id = ?')
    .bind(schoolId).first<any>().catch(() => null)
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  const messages = await listSchoolOperatorMessages(c.env.DB, schoolId)
  await markReadByOperator(c.env.DB, schoolId)
  return c.json({ school, messages })
})

ops.post('/schools/:id/messages', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`opsmsg:${operator.id}`, 60, 10 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const schoolId = Number(c.req.param('id'))
  if (!Number.isInteger(schoolId) || schoolId <= 0) return c.json({ error: '学校が見つかりません' }, 404)
  const school = await c.env.DB.prepare('SELECT id, code, name FROM schools WHERE id = ?')
    .bind(schoolId).first<any>().catch(() => null)
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  const body = await c.req.json().catch(() => ({}))
  const text = String(body?.body || '').trim()
  if (!text) return c.json({ error: 'メッセージを入力してください' }, 400)
  const lenErr = checkLen(text, 2000, 'メッセージ')
  if (lenErr) return c.json({ error: lenErr }, 400)
  const senderName = operator.name || operator.username || '運営者'
  const id = await insertOperatorMessage(c.env.DB, schoolId, 'operator', null, senderName, text)
  await opsAudit(c.env.DB, operator, 'operator_message_send', `${school.name} (${school.code}) へメッセージ送信`)
  notifySchoolAdminsOfMessage(c.env.DB, schoolId, text).catch(() => {})
  return c.json({ ok: true, id })
})

// ---- 意見箱（運営管理者だけ。学校ごとに分けて表示し、投稿者本人にだけ返信できる）----
// 学校の管理者・先生には見せない。学校側APIは本人のスレッドしか返さない。
ops.get('/opinion-box', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const threads = await listOpinionThreads(c.env.DB)
  return c.json({ threads, unread_total: threads.reduce((n: number, t: any) => n + (t.unread || 0), 0) })
})

async function opsOpinionThread(c: any): Promise<any | null> {
  const operator = await getOperator(c)
  if (!operator) return null
  const schoolId = Number(c.req.param('id'))
  const userId = Number(c.req.param('userId'))
  if (!Number.isInteger(schoolId) || schoolId <= 0 || !Number.isInteger(userId) || userId <= 0) {
    return { operator, school: null, user: null }
  }
  const school = await c.env.DB.prepare('SELECT id, code, name, status FROM schools WHERE id = ?')
    .bind(schoolId).first<any>().catch(() => null)
  // 投稿者はその学校のユーザーでなければならない（他校ID指定では開けない）
  const user = school ? await c.env.DB.prepare(
    'SELECT id, name, login_id, username, grade, class_num, number, role FROM users WHERE id = ? AND school_id = ?'
  ).bind(userId, schoolId).first<any>().catch(() => null) : null
  return { operator, school, user, schoolId, userId }
}

ops.get('/schools/:id/opinion-box/:userId', async (c) => {
  const ctx = await opsOpinionThread(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school || !ctx.user) return c.json({ error: '見つかりません' }, 404)
  const messages = await listOpinionThread(c.env.DB, ctx.schoolId, ctx.userId)
  await markOpinionReadByOperator(c.env.DB, ctx.schoolId, ctx.userId)
  return c.json({ school: ctx.school, user: ctx.user, messages })
})

ops.post('/schools/:id/opinion-box/:userId', async (c) => {
  const ctx = await opsOpinionThread(c)
  if (!ctx) return c.json({ error: 'ログインが必要です' }, 401)
  if (!ctx.school || !ctx.user) return c.json({ error: '見つかりません' }, 404)
  if (!rateLimit(`opsopinion:${ctx.operator.id}`, 60, 10 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const text = String(body?.body || '').trim()
  if (!text) return c.json({ error: '返信を入力してください' }, 400)
  const lenErr = checkLen(text, 2000, '返信')
  if (lenErr) return c.json({ error: lenErr }, 400)
  const senderName = ctx.operator.name || ctx.operator.username || '運営管理者'
  const id = await insertOpinionMessage(c.env.DB, ctx.schoolId, ctx.userId, 'operator', senderName, text)
  await opsAudit(c.env.DB, ctx.operator, 'opinion_box_reply', `${ctx.school.name} (${ctx.school.code}) の意見箱へ返信`)
  notifyUserOfOpinionReply(c.env.DB, ctx.schoolId, ctx.userId, text).catch(() => {})
  return c.json({ ok: true, id })
})

// ---- 掲示板（運営管理者だけが投稿。学校側は見るだけ）----
ops.get('/bulletin', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const notices = await listAllNotices(c.env.DB)
  const schools = await c.env.DB.prepare('SELECT id, code, name, status FROM schools ORDER BY id ASC').all<any>()
  return c.json({ notices, schools: schools.results || [] })
})

ops.post('/bulletin', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`opsbulletin:${operator.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const title = String(body?.title || '').trim() || null
  const content = String(body?.content || '').trim()
  if (!content) return c.json({ error: 'お知らせの内容を入力してください' }, 400)
  for (const [v, max, label] of [[title, 200, 'タイトル'], [content, 5000, '内容']] as const) {
    const err = checkLen(v, max, label)
    if (err) return c.json({ error: err }, 400)
  }
  // 宛先: 未指定/0 = 全校、それ以外はその学校だけ（存在しない学校は不可）
  let schoolId: number | null = null
  let schoolLabel = '全校'
  if (body?.school_id !== undefined && body?.school_id !== null && body?.school_id !== '' && Number(body.school_id) !== 0) {
    schoolId = Number(body.school_id)
    if (!Number.isInteger(schoolId) || schoolId <= 0) return c.json({ error: '宛先の学校が正しくありません' }, 400)
    const school = await c.env.DB.prepare('SELECT id, name, code FROM schools WHERE id = ?').bind(schoolId).first<any>().catch(() => null)
    if (!school) return c.json({ error: '宛先の学校が見つかりません' }, 404)
    schoolLabel = `${school.name} (${school.code})`
  }
  const days = Number(body?.expires_days || 0)
  const expiresAt = Number.isInteger(days) && days >= 1 && days <= 365
    ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
    : null
  const operatorName = operator.name || operator.username || '運営管理者'
  const id = await insertNotice(c.env.DB, schoolId, operator.id, operatorName, title, content, !!body?.is_important, expiresAt)
  await opsAudit(c.env.DB, operator, 'bulletin_post', `掲示板へお知らせ（${schoolLabel}）: ${(title || content).slice(0, 60)}`)
  notifySchoolsOfNotice(c.env.DB, schoolId, title, content).catch(() => {})
  return c.json({ ok: true, id })
})

ops.delete('/bulletin/:id', async (c) => {
  const operator = await getOperator(c)
  if (!operator) return c.json({ error: 'ログインが必要です' }, 401)
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: '見つかりません' }, 404)
  const deleted = await deleteNotice(c.env.DB, id)
  if (!deleted) return c.json({ error: '見つかりません' }, 404)
  await opsAudit(c.env.DB, operator, 'bulletin_delete', `掲示板のお知らせを削除（ID:${id}）`)
  cacheInvalidate('posts:')
  return c.json({ ok: true })
})

export default ops
