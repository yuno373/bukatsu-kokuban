import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { hashPassword, verifyPassword, needsRehash, weakPasswordReason } from '../password'
import { hashSessionId, clientIp, rateLimit, RATE_LIMIT_ERROR, checkLen, revokeSessions, auditLog, loginLockRemainingMinutes, recordLoginFailure, recordLoginSuccess, recordSecurityEvent, hasImpersonationName } from '../security'
import type { LoginGuardRule } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate, invalidateAuthUser } from '../cache'
import { isPEChecklistEnabled } from '../feature-flags'
import { ensureSchools, getSchoolByCode, getSchoolById, parseStringList, DEFAULT_CLUBS, DEFAULT_COMMITTEES } from '../school'
import { accountSecurityLockRemaining } from '../security-hash'
import { getSchemaVersion, SCHEMA_VERSION } from '../schema'

type Bindings = { DB: any }

const auth = new Hono<{ Bindings: Bindings }>()


// ロック時の案内（残り時間＋先生への再設定依頼）。先生がパスワードを変更するとロックは解除される。
function loginLockedResponse(c: any, remainingMinutes: number) {
  const remaining = Math.max(1, remainingMinutes)
  return c.json({
    error: `ログインがロックされました。あと約${remaining}分で自動的に解除されます。急ぐ場合は、先生にパスワードの再設定をお願いしてください（先生が再設定するとすぐにログインできます）。`,
    code: 'login_locked',
    remaining_minutes: remaining,
  }, 429)
}

function generateSessionId(): string { return Array.from(crypto.getRandomValues(new Uint8Array(32))).map((b) => b.toString(16).padStart(2, '0')).join('') }

// 学校はURLの /s/学校コード（school_code）で判断する。ログインIDだけでは学校を推測できない。
// ロックは「学校+ID」「IP」「IP+学校+ID」の3軸。失敗が続くほど待ち時間が倍になる。
async function notifyLoginLocked(db: any, school: any, targetUser: any, ip: string) {
  try {
    await auditLog(db, null, 'login_locked', `user:${targetUser.id}`,
      `${targetUser.name}のアカウントがログイン失敗の繰り返しでロックされました（IP:${ip}）`,
      { targetName: targetUser.name, schoolId: school.id })
    const admins = await db.prepare(
      `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.school_id = ? AND ur.role IN ('admin', 'sub_admin')`
    ).bind(school.id).all<any>()
    const when = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const title = 'システム連絡：ログインがロックされました'
    const body = `${targetUser.name}さんのアカウントでログイン失敗が繰り返されたため、一時的にロックしました（${when}）。心当たりがない場合は外部からの試行の可能性があります。`
    await Promise.all((admins.results || []).map((r: any) =>
      db.prepare("INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'system_notice', ?, ?, NULL)")
        .bind(school.id, r.id, title, body).run()
    ))
    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
  } catch {}
}

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }

async function enrichUser(db: any, user: any): Promise<any> {
  const [roles0, peEnabled] = await Promise.all([
    getUserRoles(db, user.id),
    isPEChecklistEnabled(db, user.school_id || 1),
  ])
  let roles = roles0
  if (!roles.length && user.role) roles = [user.role]
  const { password_hash: _pw, school_clubs_json: _cj, school_committees_json: _mj, ...safe } = user
  let school: any = null
  if (user.school_code) {
    school = {
      id: user.school_id || 1, code: user.school_code, name: user.school_name,
      clubs: parseStringList(user.school_clubs_json, DEFAULT_CLUBS),
      committees: parseStringList(user.school_committees_json, DEFAULT_COMMITTEES),
    }
  } else {
    school = await getSchoolById(db, user.school_id || 1).catch(() => null)
  }
  if (school) school.features = { pe_checklist: peEnabled }
  return {
    ...safe,
    school_id: user.school_id || 1,
    school,
    roles,
    is_staff: roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r)),
    is_captain_role: roles.some((r: string) => ['captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council'].includes(r)),
    is_admin: roles.includes('admin'),
    is_teacher: roles.includes('teacher'),
  }
}

async function getSessionUser(c: any) {
  const u = await getAuthUser(c)
  return u ? { ...u, user_id: u.id } : null
}

let ensureTablePromise: Promise<void> | null = null
async function ensureTable(db: any) {
  if (!db) return
  if (!ensureTablePromise) {
    ensureTablePromise = ensureTableOnce(db).catch((e) => { ensureTablePromise = null; throw e })
  }
  return ensureTablePromise
}
async function ensureTableOnce(db: any) {
  // スキーマ初期化済みなら何もしない（ログイン時の直列クエリ約36回を削減）
  if ((await getSchemaVersion(db)) === SCHEMA_VERSION) return
  await db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run().catch(() => {})
  await db.prepare(`CREATE TABLE IF NOT EXISTS user_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, role)
  )`).run().catch(() => {})
  await db.prepare(`CREATE TABLE IF NOT EXISTS profile_change_requests (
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
  )`).run().catch(() => {})
  await db.prepare("ALTER TABLE users ADD COLUMN login_id TEXT").run().catch(() => {})
  await db.prepare("ALTER TABLE users ADD COLUMN homeroom_year INTEGER DEFAULT NULL").run().catch(() => {})
  await db.prepare("ALTER TABLE users ADD COLUMN roles_text TEXT DEFAULT NULL").run().catch(() => {})
  await db.prepare("ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1").run().catch(() => {})
  await db.prepare("ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0").run().catch(() => {})
  await db.prepare("ALTER TABLE notification_settings ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP").run().catch(() => {})
  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)',
    'CREATE INDEX IF NOT EXISTS idx_users_login_id ON users(login_id)',
    'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_notifications_user_read_created ON notifications(user_id, is_read, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_messages_thread_created ON messages(thread_id, created_at)',
    'CREATE INDEX IF NOT EXISTS idx_thread_members_user ON thread_members(user_id, thread_id)',
    'CREATE INDEX IF NOT EXISTS idx_posts_category_target_created ON posts(category, target, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_users_name ON users(name)',
    'CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_reactions_post ON reactions(post_id, emoji)',
    'CREATE INDEX IF NOT EXISTS idx_reactions_message ON reactions(message_id)',
    'CREATE INDEX IF NOT EXISTS idx_message_reads_user ON message_reads(user_id, message_id)',
    'CREATE INDEX IF NOT EXISTS idx_messages_thread_deleted ON messages(thread_id, is_deleted, id)',
    'CREATE INDEX IF NOT EXISTS idx_notifications_user_type_created ON notifications(user_id, type, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_questions_asker ON questions(asker_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_questions_target ON questions(target_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_consultations_student ON consultations(student_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_consultations_teacher ON consultations(teacher_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_survey_answers_survey_user ON survey_answers(survey_id, user_id)',
    'CREATE INDEX IF NOT EXISTS idx_survey_answers_question ON survey_answers(question_id, answer)',
    'CREATE INDEX IF NOT EXISTS idx_survey_questions_survey ON survey_questions(survey_id, order_num)',
    'CREATE INDEX IF NOT EXISTS idx_files_r2key ON files(r2_key)',
    'CREATE INDEX IF NOT EXISTS idx_posts_file_url ON posts(file_url)',
    'CREATE INDEX IF NOT EXISTS idx_users_avatar ON users(avatar_url)',
    'CREATE INDEX IF NOT EXISTS idx_profile_change_user_status ON profile_change_requests(user_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_users_club ON users(club)',
    'CREATE INDEX IF NOT EXISTS idx_users_committee ON users(committee)',
    'CREATE INDEX IF NOT EXISTS idx_users_grade_class ON users(grade, class_num)',
  ]
  if (typeof db.batch === 'function') {
    await db.batch(indexes).catch(async () => {
      for (const sql of indexes) await db.prepare(sql).run().catch(() => {})
    })
  } else {
    for (const sql of indexes) await db.prepare(sql).run().catch(() => {})
  }
}

async function findUserByLogin(db: any, identifier: string, schoolId: number) {
  // OR条件はインデックスが効かず全件スキャンになるため、列ごとに引く。必ず自校内だけを探す
  for (const col of ['username', 'login_id', 'name']) {
    try {
      const u = await db.prepare(`SELECT * FROM users WHERE school_id = ? AND ${col} = ?`).bind(schoolId, identifier).first<any>()
      if (u) return u
    } catch (e: any) {
      if (e?.code === 'd1_limit') throw e
    }
  }
  return null
}

auth.post('/login', async (c) => {
  try {
    if (!c.env.DB) {
      return c.json({ error: 'データベースに接続できません。Renderの環境変数を確認してください' }, 500)
    }

    const body = await c.req.json().catch(() => ({}))
    const toHalfWidth = (s: string) => s.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    const username = toHalfWidth(String(body.username || '').trim())
    const password = toHalfWidth(String(body.password || ''))
    if (username.length > 100 || password.length > 200) return c.json({ error: '入力が長すぎます' }, 400)
    if (!username || !password) {
      return c.json({ error: 'ユーザー名とパスワードが必要です' }, 400)
    }

    const ip = clientIp(c)
    const schoolCode = String(body.school_code || 'jochu').trim().toLowerCase()
    const acctKey = `acct:${schoolCode}:${username}`
    const guardRules: LoginGuardRule[] = [
      { key: acctKey, threshold: 5, baseLockMinutes: 15, maxLockMinutes: 240 },
      { key: `ipacct:${ip}:${schoolCode}:${username}`, threshold: 5, baseLockMinutes: 15, maxLockMinutes: 240 },
      { key: `ip:${ip}`, threshold: 50, baseLockMinutes: 15, maxLockMinutes: 120 },
    ]
    const remaining = loginLockRemainingMinutes(guardRules)
    if (remaining > 0) return loginLockedResponse(c, remaining)

    await ensureTable(c.env.DB)
    await ensureSchools(c.env.DB)
    const school = await getSchoolByCode(c.env.DB, schoolCode)
    if (!school) {
      await verifyPassword(password, 'pbkdf2$600000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=').catch(() => false)
      const locked = recordLoginFailure(guardRules)
      if (locked.includes(acctKey)) return loginLockedResponse(c, loginLockRemainingMinutes(guardRules))
      return c.json({ error: 'ログインIDまたはパスワードが違います' }, 401)
    }
    if (school.status !== 'active') return c.json({ error: 'この学校は現在利用停止中です。学校の管理者に連絡してください' }, 403)

    const user = await findUserByLogin(c.env.DB, username, school.id)

    if (!user) {
      // ユーザー存在の有無を漏らさない（ダミー検証で時間差も抑える。ロック案内も実在時と同じ）
      await verifyPassword(password, 'pbkdf2$600000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=').catch(() => false)
      const locked = recordLoginFailure(guardRules)
      if (locked.includes(acctKey)) return loginLockedResponse(c, loginLockRemainingMinutes(guardRules))
      return c.json({ error: 'ログインIDまたはパスワードが違います' }, 401)
    }

    const valid = await verifyPassword(password, user.password_hash || '')
    if (valid && needsRehash(user.password_hash || '')) {
      const upgraded = await hashPassword(password)
      await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(upgraded, user.id).run().catch(() => {})
    }
    if (!valid) {
      const locked = recordLoginFailure(guardRules)
      if (locked.includes(acctKey)) {
        await notifyLoginLocked(c.env.DB, school, user, ip)
        return loginLockedResponse(c, loginLockRemainingMinutes(guardRules))
      }
      return c.json({ error: 'ログインIDまたはパスワードが違います' }, 401)
    }

    if (user.is_active === 0) return c.json({ error: 'このアカウントは停止されています' }, 403)
    // 他校アクセス試行の繰り返しによる一時ロック中はログインさせない
    const securityLock = accountSecurityLockRemaining(user.id)
    if (securityLock > 0) {
      return c.json({
        error: `不正なアクセスが検知されたため、このアカウントは一時的にロックされています。あと約${securityLock}分で自動的に解除されます。心当たりがない場合は先生に連絡してください`,
        code: 'security_locked', remaining_minutes: securityLock,
      }, 429)
    }

    recordLoginSuccess([acctKey, `ipacct:${ip}:${schoolCode}:${username}`], [`ip:${ip}`])

    // ログイン時にセッションを再発行（固定化防止）。旧Cookieのセッションは失効させる
    const oldSessionId = getCookie(c, 'session')
    if (oldSessionId) {
      await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await hashSessionId(oldSessionId)).run().catch(() => {})
      cacheInvalidate(`auth:${await hashSessionId(oldSessionId)}`)
    }
    const sessionId = generateSessionId()
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()

    await c.env.DB.prepare(
      'INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)'
    ).bind(await hashSessionId(sessionId), user.id, expiresAt).run()

    setCookie(c, 'session', sessionId, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      maxAge: 7 * 24 * 60 * 60,
      path: '/'
    })

    const enriched = await enrichUser(c.env.DB, user)
    return c.json({ success: true, user: enriched })
  } catch (e: any) {
    if (e?.code === 'd1_limit') return c.json({ error: '本日の利用上限に達しました。明日朝9時以降に復旧します', code: 'd1_limit' }, 503)
    console.error('[login]', e)
    return c.json({ error: 'ログイン処理でエラーが発生しました' }, 500)
  }
})

auth.get('/profile', async (c) => {
  try { await ensureTable(c.env.DB) } catch {}
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  const user = await c.env.DB.prepare(
    'SELECT id, school_id, username, login_id, role, name, grade, class_num, number, club, committee, subject, is_homeroom, homeroom_class, homeroom_year, avatar_url, bio, first_login, must_change_password FROM users WHERE id = ?'
  ).bind(session.user_id).first<any>()
  if (!user) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  const enriched = await enrichUser(c.env.DB, user)
  return c.json({ user: enriched })
})

// 自分の変更リクエスト状況
auth.get('/profile/changes', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  const requests = await c.env.DB.prepare(
    "SELECT field_name, old_value, new_value, status, reviewed_at, created_at FROM profile_change_requests WHERE user_id = ? ORDER BY created_at DESC"
  ).bind(session.user_id).all<any>()
  return c.json({ requests: requests.results || [] })
})

// プロフィール更新（自分）
auth.put('/profile', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  const roles = await getUserRoles(c.env.DB, session.user_id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  const body = await c.req.json()
  for (const [field, max, label] of [['name', 50, '名前'], ['bio', 500, '自己紹介'], ['club', 50, '部活動'], ['committee', 50, '委員会'], ['avatar_url', 200, 'アバター']] as const) {
    const err = checkLen(body[field], max, label)
    if (err) return c.json({ error: err }, 400)
  }
  if (body.avatar_url !== undefined && body.avatar_url !== null && body.avatar_url !== '' &&
      !/^\/api\/upload\//.test(String(body.avatar_url)) && String(body.avatar_url).length > 16) {
    return c.json({ error: 'アバターの形式が正しくありません' }, 400)
  }
  // 先生・管理者や他人のログインIDと同じ名前への変更はなりすましになるため禁止
  if (body.name !== undefined && String(body.name) !== String(session.name || '') &&
      await hasImpersonationName(c.env.DB, session.school_id || 1, session.user_id, body.name)) {
    return c.json({ error: 'その名前は使えません（先生・管理者や他のユーザーのログインIDと同じ名前にはできません）' }, 400)
  }

  // 管理者/先生は直接更新可
  if (isStaff) {
    const allowedFields = ['name', 'bio', 'club', 'committee', 'avatar_url'] as const
    const updates: string[] = []
    const params: any[] = []
    for (const field of allowedFields) {
      if (body[field] !== undefined) {
        updates.push(`${field} = ?`)
        params.push(body[field])
      }
    }
    if (updates.length === 0) return c.json({ error: '変更できる項目がありません' }, 400)
    params.push(session.user_id)
    await c.env.DB.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run()
    return c.json({ success: true, direct: true })
  }

  // 生徒の処理
  await ensureTable(c.env.DB)
  const user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first<any>()
  if (!user) return c.json({ error: 'ユーザーが見つかりません' }, 404)

  // 直接編集期間チェック（期間内は承認不要で直接更新）
  const deadlineSetting = await c.env.DB.prepare("SELECT value FROM admin_settings WHERE school_id = ? AND key = 'allow_changes_until'").bind(session.school_id || 1).first<any>().catch(() => null)
  let directEdit = false
  if (deadlineSetting?.value) {
    const deadline = new Date(deadlineSetting.value)
    directEdit = Date.now() <= deadline.getTime()
  }
  if (directEdit) {
    const editable = ['name', 'grade', 'class_num', 'number', 'club', 'committee'] as const
    const updates: string[] = []; const params: any[] = []
    for (const field of editable) {
      if (body[field] !== undefined && String(body[field] ?? '') !== String(user[field] || '')) {
        updates.push(`${field} = ?`); params.push(body[field] ?? '')
      }
    }
    if (updates.length > 0) {
      params.push(session.user_id)
      await c.env.DB.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run()
    }
    // bioとavatar_urlも直接更新
    if (body.bio !== undefined) await c.env.DB.prepare('UPDATE users SET bio = ? WHERE id = ?').bind(body.bio, session.user_id).run()
    if (body.avatar_url !== undefined) await c.env.DB.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').bind(body.avatar_url, session.user_id).run()
    return c.json({ success: true, direct: true })
  }

  // 期間外は承認リクエスト（常時送信可）
  const needApprovalFields = ['name', 'grade', 'class_num', 'number', 'club', 'committee'] as const
  let hasPending = false
  for (const field of needApprovalFields) {
    if (body[field] !== undefined && String(body[field] ?? '') !== String(user[field] || '')) {
      const existing = await c.env.DB.prepare(
        "SELECT id FROM profile_change_requests WHERE user_id = ? AND field_name = ? AND status = 'pending'"
      ).bind(session.user_id, field).first()
      if (existing) continue
      await c.env.DB.prepare(
        'INSERT INTO profile_change_requests (school_id, user_id, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?)'
      ).bind(session.school_id || 1, session.user_id, field, String(user[field] || ''), String(body[field] ?? '')).run()
      hasPending = true
    }
  }
  // bioとavatar_urlは生徒も直接更新可
  if (body.bio !== undefined) {
    await c.env.DB.prepare('UPDATE users SET bio = ? WHERE id = ?').bind(body.bio, session.user_id).run()
  }
  if (body.avatar_url !== undefined) {
    await c.env.DB.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').bind(body.avatar_url, session.user_id).run()
  }

  return c.json({ success: true, pending: hasPending })
})

// パスワード変更（自分）
auth.post('/password', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  if (!rateLimit(`pwchange:${session.user_id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { current_password, new_password } = await c.req.json()
  if (!current_password || !new_password) return c.json({ error: '現在のパスワードと新しいパスワードが必要です' }, 400)
  if (String(new_password).length < 8 || String(new_password).length > 200) return c.json({ error: 'パスワードは8文字以上200文字以内' }, 400)
  const weakNew = weakPasswordReason(String(new_password)); if (weakNew) return c.json({ error: weakNew }, 400)

  const user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first<any>()
  const valid = await verifyPassword(current_password, user.password_hash)
  if (!valid) return c.json({ error: '現在のパスワードが違います' }, 401)

  const hash = await hashPassword(new_password)
  if (await verifyPassword(new_password, user.password_hash)) return c.json({ error: '今のパスワードと同じものは使えません' }, 400)
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').bind(hash, session.user_id).run()
  invalidateAuthUser(session.user_id)
  // 他の端末のセッションは全て失効（盗まれたセッション対策）
  await revokeSessions(c.env.DB, session.user_id, await hashSessionId(sessionId))
  await auditLog(c.env.DB, session.user_id, 'password_change', `user:${session.user_id}`, '自分のパスワードを変更')
  return c.json({ success: true })
})

auth.post('/logout', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (sessionId) {
    const sess = await getSessionUser(c).catch(() => null)
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await hashSessionId(sessionId)).run()
    if (sess) invalidateAuthUser(sess.user_id)
    cacheInvalidate(`auth:${await hashSessionId(sessionId)}`)
    deleteCookie(c, 'session', { path: '/' })
  }
  return c.json({ success: true })
})

auth.get('/me', async (c) => {
  try { await ensureTable(c.env.DB) } catch {}
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)

  const session = await getSessionUser(c)

  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  const user = await c.env.DB.prepare(
    'SELECT id, school_id, username, login_id, role, name, grade, class_num, number, club, committee, subject, is_homeroom, homeroom_class, homeroom_year, avatar_url, bio, first_login, must_change_password, roles_text FROM users WHERE id = ?'
  ).bind(session.user_id).first<any>()

  if (!user) return c.json({ error: 'ユーザーが見つかりません' }, 404)

  const enriched = await enrichUser(c.env.DB, user)
  return c.json({ user: enriched })
})

auth.post('/setup', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)

  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  const body = await c.req.json()
  const { name, grade, class_num, number, password, current_password, subject, is_homeroom, homeroom_class, homeroom_year } = body
  if (!name || String(name).length > 50) return c.json({ error: '名前を50文字以内で入力してください' }, 400)
  const nameErr = checkLen(subject, 50, '教科')
  if (nameErr) return c.json({ error: nameErr }, 400)

  const user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
    .bind(session.user_id).first<any>()
  if (!user) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  if (await hasImpersonationName(c.env.DB, user.school_id || 1, session.user_id, name)) {
    return c.json({ error: 'その名前は使えません（先生・管理者や他のユーザーのログインIDと同じ名前にはできません）' }, 400)
  }
  // 教科・担任は先生・管理者だけが設定できる（生徒が先生のように見せるのを防ぐ）
  const setupRoles = await getUserRoles(c.env.DB, session.user_id)
  const setupIsStaff = setupRoles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
    || ['admin', 'sub_admin', 'teacher'].includes(user.role)

  // 初回設定以外での再実行は現在のパスワード確認を必須にする
  // （初回は初期パスワードでログイン済みのため不要。強制変更を妨げない）
  if (!user.first_login && !user.must_change_password) {
    if (!current_password) return c.json({ error: '現在のパスワードを入力してください' }, 400)
    const okPw = await verifyPassword(String(current_password), user.password_hash || '')
    if (!okPw) return c.json({ error: '現在のパスワードが違います' }, 401)
  }
  if (password && (String(password).length < 8 || String(password).length > 200)) {
    return c.json({ error: 'パスワードは8文字以上200文字以内' }, 400)
  }
  if (password) { const weak = weakPasswordReason(String(password)); if (weak) return c.json({ error: weak }, 400) }
  // 初回セットアップ／初期パスワードのままでは完了できない（強制変更）
  if (user.first_login || user.must_change_password) {
    if (!password) return c.json({ error: '新しいパスワードを設定してください（初期パスワードのままでは使えません）', code: 'must_change_password' }, 400)
    if (await verifyPassword(String(password), user.password_hash || '')) {
      return c.json({ error: '初期パスワードと同じものは使えません。別のパスワードにしてください', code: 'must_change_password' }, 400)
    }
  }

  let updateFields: string[] = ['name = ?', 'first_login = 0', 'must_change_password = 0', 'updated_at = datetime("now")']
  let params: any[] = [name]

  if (grade !== undefined) { updateFields.push('grade = ?'); params.push(grade) }
  if (class_num !== undefined) { updateFields.push('class_num = ?'); params.push(class_num) }
  if (number !== undefined) { updateFields.push('number = ?'); params.push(number) }
  if (setupIsStaff && subject !== undefined) { updateFields.push('subject = ?'); params.push(subject) }
  if (setupIsStaff && is_homeroom !== undefined) { updateFields.push('is_homeroom = ?'); params.push(is_homeroom ? 1 : 0) }
  if (setupIsStaff && homeroom_class !== undefined) { updateFields.push('homeroom_class = ?'); params.push(homeroom_class) }
  if (setupIsStaff && homeroom_year !== undefined) { updateFields.push('homeroom_year = ?'); params.push(homeroom_year) }

  if (password) {
    const hash = await hashPassword(password)
    updateFields.push('password_hash = ?')
    params.push(hash)
  }

  params.push(session.user_id)
  await c.env.DB.prepare(
    `UPDATE users SET ${updateFields.join(', ')} WHERE id = ?`
  ).bind(...params).run()

  const ns = await c.env.DB.prepare('SELECT id FROM notification_settings WHERE user_id = ?')
    .bind(session.user_id).first()
  if (!ns) {
    await c.env.DB.prepare(
      'INSERT INTO notification_settings (user_id) VALUES (?)'
    ).bind(session.user_id).run()
  }

  const updatedUser = await c.env.DB.prepare(
    'SELECT id, school_id, username, login_id, role, name, grade, class_num, number, club, committee, subject, is_homeroom, homeroom_class, homeroom_year, avatar_url, bio, first_login, must_change_password FROM users WHERE id = ?'
  ).bind(session.user_id).first<any>()

  if (password) await revokeSessions(c.env.DB, session.user_id, await hashSessionId(sessionId))
  invalidateAuthUser(session.user_id)
  const enriched = await enrichUser(c.env.DB, updatedUser)
  return c.json({ success: true, user: enriched })
})

auth.post('/reset-setup', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  const user = await c.env.DB.prepare(
    'SELECT role, name FROM users WHERE id = ?'
  ).bind(session.user_id).first<any>()
  if (!user) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  if (!['teacher', 'sub_admin', 'admin'].includes(user.role)) return c.json({ error: '許可されていません' }, 403)
  await c.env.DB.prepare(
    "UPDATE users SET first_login = 1, name = '', is_homeroom = 0, homeroom_class = NULL, homeroom_year = NULL, subject = NULL, updated_at = datetime('now') WHERE id = ?"
  ).bind(session.user_id).run()
  return c.json({ success: true })
})

auth.post('/init', async (c) => {
  try {
    if (!c.env.DB) return c.json({ error: 'データベースに接続できません。運営管理者に連絡してください' }, 500)
    if (!rateLimit(`init:${clientIp(c)}`, 5, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
    const { username, password } = await c.req.json()
    if (!username || String(username).length > 50 || !password || String(password).length < 8 || String(password).length > 200) return c.json({ error: 'ユーザー名と8文字以上のパスワードが必要です' }, 400)
    const weakInit = weakPasswordReason(String(password)); if (weakInit) return c.json({ error: weakInit }, 400)
    await ensureTable(c.env.DB)
    const hash = await hashPassword(password)
    // ユーザーが0人のときだけ挿入できる原子的なINSERT（同時実行の競合・再実行を塞ぐ）
    const result = await c.env.DB.prepare(
      "INSERT INTO users (school_id, username, password_hash, role, name, first_login, must_change_password) SELECT 1, ?, ?, 'admin', ?, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM users) AND EXISTS (SELECT 1 FROM schools WHERE id = 1)"
    ).bind(username, hash, username).run()
    if (!result.meta?.changes) { recordSecurityEvent('init_attempt', ''); return c.json({ error: 'すでに初期設定が完了しています' }, 400) }
    const userId = result.meta.last_row_id
    await auditLog(c.env.DB, userId, 'init_admin', `user:${userId}`)
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)'
    ).bind(userId, 'admin').run()
    return c.json({ success: true, message: '管理者アカウントを作成しました' })
  } catch (e: any) {
    console.error('[init]', e)
    return c.json({ error: '初期設定でエラーが発生しました' }, 500)
  }
})

auth.get('/notification-settings', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  await c.env.DB.prepare(`CREATE TABLE IF NOT EXISTS notification_settings (
    user_id INTEGER PRIMARY KEY,
    push_enabled INTEGER DEFAULT 0,
    disaster_enabled INTEGER DEFAULT 0,
    club_post_enabled INTEGER DEFAULT 1,
    committee_post_enabled INTEGER DEFAULT 1,
    school_notice_enabled INTEGER DEFAULT 1,
    message_enabled INTEGER DEFAULT 1,
    push_subscription TEXT
  )`).run().catch(() => {})
  const ns = await c.env.DB.prepare(
    'SELECT * FROM notification_settings WHERE user_id = ?'
  ).bind(session.user_id).first<any>()
  return c.json(ns || {})
})

auth.put('/notification-settings', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  const body = await c.req.json()
  const allowed = ['push_enabled', 'disaster_enabled', 'club_post_enabled', 'committee_post_enabled', 'school_notice_enabled', 'message_enabled']
  const updates: string[] = []; const params: any[] = []
  for (const key of allowed) {
    if (body[key] !== undefined) { updates.push(`${key} = ?`); params.push(body[key] ? 1 : 0) }
  }
  if (!updates.length) return c.json({ error: '変更できる項目がありません' }, 400)
  params.push(session.user_id)
  const existing = await c.env.DB.prepare('SELECT id FROM notification_settings WHERE user_id = ?').bind(session.user_id).first()
  if (!existing) {
    await c.env.DB.prepare('INSERT INTO notification_settings (user_id) VALUES (?)').bind(session.user_id).run()
  }
  await c.env.DB.prepare(
    `UPDATE notification_settings SET ${updates.join(', ')}, updated_at = datetime("now") WHERE user_id = ?`
  ).bind(...params).run()
  return c.json({ success: true })
})

auth.post('/register', async (c) => {
  if (!rateLimit(`register:${clientIp(c)}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  // ログイン側と同じ全角→半角変換を登録でも行う（全角のまま保存すると
  // ログイン時に変換されて一致せず、二度と入れなくなるため）。
  // 招待コードは大文字化し、空白・ハイフンを取り除いて照合する（手入力対策）。
  const toHalfWidth = (v: any) => String(v ?? '').replace(/[０-９Ａ-Ｚａ-ｚ－]/g, (ch) => ch === '－' ? '-' : String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
  const token = toHalfWidth(body.token).replace(/[\s-]/g, '').toUpperCase()
  const username = toHalfWidth(body.username).trim()
  const password = toHalfWidth(body.password)
  const school_code = body.school_code
  if (!token) return c.json({ error: '招待コードを入力してください' }, 400)
  if (!username || username.length > 50 || /\s/.test(username)) {
    return c.json({ error: 'ログインIDを入力してください（空白は使えません）' }, 400)
  }
  if (!password || password.length < 8 || password.length > 200) {
    return c.json({ error: 'パスワードは8文字以上で入力してください' }, 400)
  }
  const weakReg = weakPasswordReason(password); if (weakReg) return c.json({ error: weakReg }, 400)

  // expires_at はISO形式（…T…Z）で保存されるため、文字列比較ではなく
  // datetime() で正規化して比較する。
  const regToken = await c.env.DB.prepare(
    'SELECT * FROM registration_tokens WHERE UPPER(REPLACE(REPLACE(token, \' \', \'\'), \'-\', \'\')) = ?'
  ).bind(token).first<any>()

  if (!regToken) { recordSecurityEvent('invite_failure', String(school_code || '')); return c.json({ error: '招待コードが違います。入力内容を確認してください' }, 400) }
  if (regToken.used) { recordSecurityEvent('invite_failure', String(school_code || '')); return c.json({ error: 'この招待コードは使用済みです。先生に新しいコードをもらってください' }, 400) }
  const notExpired = await c.env.DB.prepare(
    'SELECT 1 AS ok FROM registration_tokens WHERE id = ? AND datetime(expires_at) > datetime("now")'
  ).bind(regToken.id).first<any>().catch(() => null)
  if (!notExpired) { recordSecurityEvent('invite_failure', String(school_code || '')); return c.json({ error: 'この招待コードは期限切れです。先生に新しいコードをもらってください' }, 400) }

  const regSchoolId = regToken.school_id || 1
  // 招待コードの学校が停止中なら、school_codeの有無にかかわらず登録させない
  const regSchool = await getSchoolById(c.env.DB, regSchoolId).catch(() => null)
  if (!regSchool || regSchool.status !== 'active') return c.json({ error: 'この学校は現在利用停止中です' }, 403)
  // 入口URLの学校と招待コードの学校が違う場合は登録させない
  // （school_code が無い場合は招待コードの学校へ登録する）
  if (school_code) {
    const entrySchool = await getSchoolByCode(c.env.DB, String(school_code)).catch(() => null)
    if (!entrySchool || entrySchool.id !== regSchoolId) {
      recordSecurityEvent('invite_failure', String(school_code || ''))
      return c.json({ error: `この招待コードは${regSchool.name}用です。${regSchool.name}の入口（/s/${regSchool.code}）から登録してください` }, 400)
    }
  }

  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE school_id = ? AND (username = ? OR login_id = ? OR name = ?)').bind(regSchoolId, username, username, username).first()
  if (existing) return c.json({ error: 'このログインIDは既に使われています。別のIDにしてください' }, 400)

  const allowedRoles = ['student', 'teacher', 'sub_admin', 'captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council', 'admin']
  const role = allowedRoles.includes(regToken.role) ? regToken.role : 'student'

  // トークンを原子的に消費（同じ招待コードの同時使用を防ぐ）
  const claimed = await c.env.DB.prepare(
    'UPDATE registration_tokens SET used = 1 WHERE id = ? AND used = 0 AND datetime(expires_at) > datetime("now")'
  ).bind(regToken.id).run()
  if (!claimed.meta?.changes) return c.json({ error: 'この招待コードは使用済みか期限切れです。先生に新しいコードをもらってください' }, 400)

  try {
    const hash = await hashPassword(password)
    const result = await c.env.DB.prepare(
      'INSERT INTO users (school_id, username, login_id, password_hash, role, first_login, must_change_password) VALUES (?, ?, ?, ?, ?, 1, 1)'
    ).bind(regSchoolId, username, username, hash, role).run()

    const userId = result.meta.last_row_id
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)'
    ).bind(userId, role).run()
  } catch (e) {
    console.error('[register]', e)
    await c.env.DB.prepare('UPDATE registration_tokens SET used = 0 WHERE id = ?').bind(regToken.id).run().catch(() => {})
    return c.json({ error: '登録に失敗しました。もう一度お試しください' }, 500)
  }

  return c.json({ success: true, username, role, school_code: regSchool.code, school_name: regSchool.name })
})

// 通知一覧
auth.get('/notifications', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  const peek = c.req.query('peek') === '1'
  if (peek) {
    // ポーリング用: 既読更新せず、直近20件を30秒キャッシュ
    const notifications = await cached(`notif:${session.user_id}`, 90_000, async () => {
      const r = await c.env.DB.prepare(
        "SELECT * FROM notifications WHERE user_id = ? AND (type IS NULL OR type != 'self') ORDER BY created_at DESC LIMIT 20"
      ).bind(session.user_id).all<any>()
      return r.results || []
    })
    return c.json({ notifications })
  }
  const notifs = await c.env.DB.prepare(
    "SELECT * FROM notifications WHERE user_id = ? AND (type IS NULL OR type != 'self') ORDER BY created_at DESC LIMIT 50"
  ).bind(session.user_id).all<any>()
  // 既読は1件ずつ（通知を押して該当画面を見たとき）だけ付ける。LINE方式。
  cacheInvalidate(`notif:${session.user_id}`)
  return c.json({ notifications: notifs.results })
})

// 通知既読
auth.post('/notifications/:id/read', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  const id = parseInt(c.req.param('id'))
  const notif = await c.env.DB.prepare('SELECT * FROM notifications WHERE id = ? AND user_id = ?').bind(id, session.user_id).first()
  if (!notif) return c.json({ error: '見つかりません' }, 404)

  await c.env.DB.prepare("UPDATE notifications SET is_read = 1 WHERE id = ?").bind(id).run()
  cacheInvalidate(`notif:${session.user_id}`); cacheInvalidate(`notifcount:${session.user_id}`)
  return c.json({ success: true, id })
})

// すべて既読（一気に既読ボタン用）
auth.post('/notifications/read-all', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  const r = await c.env.DB.prepare(
    "UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0 AND (type IS NULL OR type != 'self')"
  ).bind(session.user_id).run().catch(() => null)
  cacheInvalidate(`notif:${session.user_id}`); cacheInvalidate(`notifcount:${session.user_id}`)
  return c.json({ success: true, updated: r?.meta?.changes || 0 })
})

// 種類ごとにまとめて既読（メッセージ画面を開いたら message: の通知を全部既読、等）
auth.post('/notifications/read-by-type', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)
  const body = await c.req.json().catch(() => ({}))
  const prefix = String(body.prefix || '')
  const allowed = ['message', 'opinion_box', 'operator_message', 'question', 'consult', 'club', 'committee', 'notice', 'bulletin', 'classgroup', 'captchat']
  if (!allowed.includes(prefix)) return c.json({ error: '不正な種類です' }, 400)
  const r = await c.env.DB.prepare(
    "UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0 AND (type = ? OR type LIKE ?)"
  ).bind(session.user_id, prefix, prefix + ':%').run().catch(() => null)
  cacheInvalidate(`notif:${session.user_id}`); cacheInvalidate(`notifcount:${session.user_id}`)
  return c.json({ success: true, updated: r?.meta?.changes || 0 })
})

// 未読通知数
auth.get('/notifications/unread-count', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId) return c.json({ error: 'ログインが必要です' }, 401)
  const session = await getSessionUser(c)
  if (!session) return c.json({ error: 'セッションの有効期限が切れました。再度ログインしてください' }, 401)

  // is_readカラムがない場合は0を返す
  const count = await cached(`notifcount:${session.user_id}`, 90_000, async () => {
    try {
      const r = await c.env.DB.prepare(
        "SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND is_read = 0 AND (type IS NULL OR type != 'self')"
      ).bind(session.user_id).first<any>()
      return r?.cnt || 0
    } catch (e: any) {
      if (e?.code === 'd1_limit') throw e
      return 0
    }
  })
  return c.json({ count })
})

export default auth
