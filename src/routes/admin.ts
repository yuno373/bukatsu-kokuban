import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import webpush from 'web-push'
import { hashPassword, verifyPassword, weakPasswordReason } from '../password'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, checkLen, revokeSessions, auditLog, ALL_ROLES, isOwnSchoolFileUrl, clearLoginGuardByIdentifier, isValidPushEndpoint, hasImpersonationName } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate, invalidateAuthUser } from '../cache'
import { getLatestDiagnostics } from '../diagnostics'
import {
  listOwnOpinionMessages, countUnreadOpinionForUser, markOpinionReadByUser,
  insertOpinionMessage, notifyOperatorsOfOpinion,
} from '../opinion-box'
import { sendPushToRow, parseSubs } from '../push'
import { hasCrossSchoolUserIds, CROSS_SCHOOL_ERROR } from '../cross-school-guard'
import {
  listSchoolOperatorMessages, countUnreadForSchool, markReadBySchool,
  insertOperatorMessage, notifyOperatorsOfMessage,
} from '../operator-messages'

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || ''
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || ''
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)
}

type Bindings = { DB: any; R2: any }
const admin = new Hono<{ Bindings: Bindings }>()

async function getUser(c: any) { return getAuthUser(c) }

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }


function isStaff(roles: string[]): boolean {
  return roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
}

function isAdmin(roles: string[]): boolean {
  return roles.includes('admin')
}

const STAFF_ROLES = ['admin', 'sub_admin', 'teacher']
// ユーザー削除（個別・一括共通）。
// - D1は1クエリの変数が最大100個なので、人数が多いと一括削除が失敗していた。50人ずつに分ける。
// - ON DELETE CASCADEでない参照（招待コード発行者・通知作成者・貸出者・許可/変更ログの実行者）が
//   残っていると外部キー制約で削除全体が失敗するため、先に切り離す。
async function deleteUsers(db: any, schoolId: number, ids: number[]): Promise<number> {
  let deleted = 0
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50)
    const ph = chunk.map(() => '?').join(',')
    const cleanups = [
      `UPDATE registration_tokens SET created_by = NULL WHERE created_by IN (${ph})`,
      `UPDATE notifications SET created_by = NULL WHERE created_by IN (${ph})`,
      `UPDATE pe_rentals SET borrower_user_id = NULL WHERE borrower_user_id IN (${ph})`,
      `DELETE FROM profile_edit_permissions WHERE granted_by IN (${ph})`,
      `DELETE FROM profile_change_logs WHERE changed_by IN (${ph})`,
      `DELETE FROM sessions WHERE user_id IN (${ph})`,
      `DELETE FROM user_roles WHERE user_id IN (${ph})`,
    ]
    for (const sql of cleanups) {
      await db.prepare(sql).bind(...chunk).run().catch(() => {})
    }
    const r = await db.prepare(`DELETE FROM users WHERE school_id = ? AND id IN (${ph})`)
      .bind(schoolId, ...chunk).run()
    deleted += r.meta?.changes || 0
  }
  return deleted
}


// 同じ学校内でログイン識別子（username/login_id/氏名）が他者と衝突しないか確認する。
// 衝突するとログイン解決が不定になり、他人のログインを吸う/不能にするため禁止。
async function hasLoginCollision(db: any, schoolId: number, selfId: number, values: (string | undefined)[]): Promise<boolean> {
  const vals = [...new Set(values.filter((v) => v !== undefined && String(v).trim() !== '').map((v) => String(v).trim()))]
  if (!vals.length) return false
  for (const v of vals) {
    const hit = await db.prepare(
      'SELECT id FROM users WHERE school_id = ? AND id != ? AND (username = ? OR login_id = ? OR name = ?) LIMIT 1'
    ).bind(schoolId, selfId, v, v, v).first<any>().catch(() => null)
    if (hit) return true
  }
  return false
}
function isStaffTarget(roles: string[]): boolean {
  return roles.some((r: string) => STAFF_ROLES.includes(r))
}

// 先生のパスワード変更をシステム連絡として報告する。
// 宛先はその学校の先生全員（管理者・副管理者含む、対象の先生本人含む）。生徒には送らない。
// 自分自身の変更は対象外。
async function notifyTeacherPasswordChange(c: any, actor: any, target: any, targetRoles: string[]): Promise<void> {
  try {
    if (!actor || !target || actor.id === target.id) return
    if (!isStaffTarget(targetRoles)) return
    const schoolId = actor.school_id || 1
    const when = new Date().toLocaleString('ja-JP', {
      timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    })
    const title = 'システム連絡：先生のパスワード変更'
    const body = `${actor.name}先生が${target.name}先生のパスワードを変更しました（${when}）`
    const teachers = await c.env.DB.prepare(
      `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.school_id = ? AND ur.role IN ('admin', 'sub_admin', 'teacher')`
    ).bind(schoolId).all<any>()
    const recipientIds = [...new Set([...(teachers.results || []).map((r: any) => r.id), target.id])]
    await Promise.all(recipientIds.map((uid: number) =>
      c.env.DB.prepare(
        "INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'system_notice', ?, ?, ?)"
      ).bind(schoolId, uid, title, body, actor.id).run()
    ))
    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
    // プッシュ通知（有効な端末のみ、レスポンスは待たない）
    const placeholders = recipientIds.map(() => '?').join(',')
    const pushUsers = await c.env.DB.prepare(
      `SELECT ns.user_id, ns.push_subscription FROM notification_settings ns
       WHERE ns.user_id IN (${placeholders}) AND ns.push_enabled = 1
         AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''`
    ).bind(...recipientIds).all<any>().catch(() => ({ results: [] }))
    const payload = JSON.stringify({ title, body, type: 'system_notice' })
    Promise.allSettled((pushUsers.results || []).map((pu: any) => pushToSubs(pu, payload, c.env.DB))).catch(() => {})
  } catch (e) {
    console.error('[notifyTeacherPasswordChange]', e)
  }
}

// 重要な操作（権限変更・削除・停止・設定変更など）は、操作ログ画面の代わりに
// その学校の先生全員（管理者・副管理者含む、実行者本人は除く）へ通知として流す。
// 生徒には送らない。通知一覧＋プッシュ（既存の仕組み）。
const ROLE_LABELS_JA: Record<string, string> = {
  admin: '管理者', sub_admin: '副管理者', teacher: '先生', captain: '部長',
  chairman: '委員長', vice_captain: '副部長', vice_chairman: '副委員長',
  student: '生徒', student_council: '生徒会',
}
async function notifyStaffImportant(c: any, actor: any, body: string): Promise<void> {
  try {
    if (!actor) return
    const schoolId = actor.school_id || 1
    const when = new Date().toLocaleString('ja-JP', {
      timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    })
    const title = 'システム連絡：重要な操作'
    const text = `${body}（${when}）`
    await c.env.DB.prepare(
      `INSERT INTO notifications (school_id, user_id, type, title, body, created_by)
       SELECT ?, u.id, 'system_notice', ?, ?, ? FROM users u
       WHERE u.school_id = ? AND COALESCE(u.is_active, 1) = 1 AND u.id != ?
         AND (u.role IN ('admin', 'sub_admin', 'teacher')
           OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id
                      AND ur.role IN ('admin', 'sub_admin', 'teacher')))`
    ).bind(schoolId, title, text, actor.id, schoolId, actor.id).run()
    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
    const pushUsers = await c.env.DB.prepare(
      `SELECT ns.user_id, ns.push_subscription FROM notification_settings ns
       JOIN users u ON u.id = ns.user_id
       WHERE u.school_id = ? AND u.id != ? AND COALESCE(u.is_active, 1) = 1
         AND ns.push_enabled = 1 AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''
         AND (u.role IN ('admin', 'sub_admin', 'teacher')
           OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id
                      AND ur.role IN ('admin', 'sub_admin', 'teacher')))`
    ).bind(schoolId, actor.id).all<any>().catch(() => ({ results: [] }))
    const payload = JSON.stringify({ title, body: text, type: 'system_notice' })
    Promise.allSettled((pushUsers.results || []).map((pu: any) => pushToSubs(pu, payload, c.env.DB))).catch(() => {})
  } catch (e) {
    console.error('[notifyStaffImportant]', e)
  }
}

// ユーザー一覧
admin.get('/users', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const users = await c.env.DB.prepare(
    `SELECT u.id, u.username, u.login_id, u.role, u.name, u.grade, u.class_num, u.number, u.club, u.committee, u.subject,
      u.is_homeroom, u.homeroom_class, u.homeroom_year, u.avatar_url, u.first_login, u.created_at, u.is_active,
     (SELECT GROUP_CONCAT(role) FROM user_roles WHERE user_id = u.id) as all_roles
     FROM users u WHERE u.school_id = ? ORDER BY u.role, u.grade, u.class_num, u.number`
  ).bind(user.school_id || 1).all<any>()

  return c.json({ users: users.results })
})

// ユーザー更新
admin.put('/users/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const myRoles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(myRoles)) return c.json({ error: '権限がありません' }, 403)

  const targetId = parseInt(c.req.param('id'))
  const target = await c.env.DB.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!target) return c.json({ error: 'ユーザーが見つかりません' }, 404)

  const targetRoles = await getUserRoles(c.env.DB, targetId)

  const body = await c.req.json()
  const { name, role, grade, class_num, number, club, committee, subject, is_homeroom, homeroom_class, homeroom_year, password, login_id, roles: newRoles } = body

  // 先生同士は編集・パスワード変更可（転職・引き継ぎ対応）。管理者アカウントは先生は変更不可。
  // 先生・管理者権限の付与制限は下で維持。操作は監査ログに残る。
  const passwordOnly = !!password && [name, role, grade, class_num, number, club, committee, subject, is_homeroom, homeroom_class, homeroom_year, login_id, newRoles].every((v: any) => v === undefined)
  const teacherPasswordChange = !isAdmin(myRoles) && targetId !== user.id && passwordOnly &&
    targetRoles.includes('teacher') && !targetRoles.includes('admin')
  if (!isAdmin(myRoles) && targetRoles.includes('admin') && targetId !== user.id) {
    return c.json({ error: '管理者アカウントは変更できません' }, 403)
  }
  // 先生が他の先生のロール（役職）を付け替えるのは不可（権限付与・剥奪は管理者のみ）
  if (!isAdmin(myRoles) && targetRoles.some((r: string) => ['teacher', 'sub_admin'].includes(r)) && targetId !== user.id &&
      (role !== undefined || Array.isArray(newRoles))) {
    return c.json({ error: '先生の権限は変更できません' }, 403)
  }
  for (const [v, max, label] of [[name, 50, '名前'], [club, 50, '部活動'], [committee, 50, '委員会'], [subject, 50, '教科'], [login_id, 50, 'ログインID']] as const) {
    const err = checkLen(v, max, label)
    if (err) return c.json({ error: err }, 400)
  }
  if (await hasLoginCollision(c.env.DB, user.school_id || 1, targetId, [login_id])) {
    return c.json({ error: 'そのログインIDは同じ学校の他のユーザーが使っています' }, 400)
  }
  if (name !== undefined && String(name) !== String(target.name || '') &&
      await hasImpersonationName(c.env.DB, user.school_id || 1, targetId, name)) {
    return c.json({ error: 'その名前は使えません（先生・管理者や他のユーザーのログインIDと同じ名前にはできません）' }, 400)
  }
  if (password && (String(password).length < 8 || String(password).length > 200)) {
    return c.json({ error: 'パスワードは8文字以上200文字以内' }, 400)
  }
  if (role !== undefined && !ALL_ROLES.includes(role)) return c.json({ error: 'ロールが正しくありません' }, 400)
  if (Array.isArray(newRoles) && (newRoles.length > ALL_ROLES.length || newRoles.some((r: any) => !ALL_ROLES.includes(r)))) {
    return c.json({ error: 'ロールが正しくありません' }, 400)
  }

  let fields: string[] = ['updated_at = datetime("now")']
  let params: any[] = []

  if (name !== undefined) { fields.push('name = ?'); params.push(name) }
  if (grade !== undefined) { fields.push('grade = ?'); params.push(grade) }
  if (class_num !== undefined) { fields.push('class_num = ?'); params.push(class_num) }
  if (number !== undefined) { fields.push('number = ?'); params.push(number) }
  if (club !== undefined) { fields.push('club = ?'); params.push(club) }
  if (committee !== undefined) { fields.push('committee = ?'); params.push(committee) }
  if (subject !== undefined) { fields.push('subject = ?'); params.push(subject) }
  if (is_homeroom !== undefined) { fields.push('is_homeroom = ?'); params.push(is_homeroom ? 1 : 0) }
  if (homeroom_class !== undefined) { fields.push('homeroom_class = ?'); params.push(homeroom_class) }
  if (homeroom_year !== undefined) { fields.push('homeroom_year = ?'); params.push(homeroom_year) }
  if (login_id !== undefined) { fields.push('login_id = ?'); params.push(login_id) }
  if (!isAdmin(myRoles) && ((role !== undefined && ['admin', 'sub_admin', 'teacher'].includes(role)) ||
      (Array.isArray(newRoles) && newRoles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))))) {
    return c.json({ error: '先生・管理者権限は付与できません' }, 403)
  }
  if (role !== undefined) { fields.push('role = ?'); params.push(role) }
  if (password) {
    const hash = await hashPassword(password)
    fields.push('password_hash = ?')
    params.push(hash)
    // 他人が設定したパスワードは初期パスワード扱い（本人が次回ログインで変更必須）
    if (targetId !== user.id) fields.push('must_change_password = 1')
  }

  if (fields.length > 1) {
    params.push(targetId)
    await c.env.DB.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).bind(...params).run()
  }

  // 複数ロール更新
  if (newRoles && Array.isArray(newRoles)) {
    await c.env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(targetId).run()
    for (const r of newRoles) {
      await c.env.DB.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)')
        .bind(targetId, r).run()
    }
  }

  invalidateAuthUser(targetId); cacheInvalidate(`qtargets:${user.school_id || 1}:`)
  // パスワード・ロール変更時は対象の既存セッションを失効
  if (password || role !== undefined || Array.isArray(newRoles)) {
    if (targetId !== user.id) await revokeSessions(c.env.DB, targetId)
  }
  const changed: string[] = []
  const fieldLabels: Record<string, string> = { name: '名前', grade: '学年', class_num: 'クラス', number: '番号', club: '部活動', committee: '委員会', subject: '教科', login_id: 'ログインID' }
  for (const [k, label] of Object.entries(fieldLabels)) {
    const v = (body as any)[k]
    if (v !== undefined && String(v ?? '') !== String(target[k] ?? '')) changed.push(`${label}:${target[k] ?? ''}→${v ?? ''}`)
  }
  if (is_homeroom !== undefined && !!is_homeroom !== !!target.is_homeroom) changed.push(`担任:${target.is_homeroom ? '有' : '無'}→${is_homeroom ? '有' : '無'}`)
  if (password) changed.push('パスワード変更')
  if (role !== undefined) changed.push(`role=${role}`)
  if (Array.isArray(newRoles)) changed.push(`roles=${newRoles.join(',')}`)
  const otherStaffPasswordChange = !!password && targetId !== user.id && isStaffTarget(targetRoles)
  if (otherStaffPasswordChange) {
    changed.push(`${user.name}先生が${target.name}先生のパスワードを変更しました`)
  } else if (password && targetId === user.id) {
    changed.push('自分のパスワードを変更')
  }
  await auditLog(c.env.DB, user.id,
    otherStaffPasswordChange ? 'user_password_change' : (password && targetId === user.id ? 'password_change' : 'user_update'),
    `user:${targetId}`, changed.join(' '), { targetName: target.name })
  if (password && targetId !== user.id) clearLoginGuardByIdentifier([target.username, target.login_id, target.name])
  if (otherStaffPasswordChange) await notifyTeacherPasswordChange(c, user, target, targetRoles)
  if (role !== undefined || Array.isArray(newRoles)) {
    cacheInvalidate(`stats:${user.school_id || 1}:`)
    const newRoleText = Array.isArray(newRoles)
      ? newRoles.map((r: string) => ROLE_LABELS_JA[r] || r).join('・') || 'なし'
      : (ROLE_LABELS_JA[role] || role)
    await notifyStaffImportant(c, user, `${user.name}先生が${target.name}さんの権限を変更しました（${newRoleText}）`)
  }
  return c.json({ success: true })
})

// ロール追加
admin.post('/users/:id/roles', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const myRoles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(myRoles)) return c.json({ error: '権限がありません' }, 403)
  const targetId = parseInt(c.req.param('id'))
  const { role } = await c.req.json()
  if (!role || !ALL_ROLES.includes(role)) return c.json({ error: 'ロールが正しくありません' }, 400)
  if (!isAdmin(myRoles) && ['admin', 'sub_admin', 'teacher'].includes(role)) {
    return c.json({ error: '先生・管理者権限は付与できません' }, 403)
  }
  const addTarget = await c.env.DB.prepare('SELECT id, name FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!addTarget) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  const addTargetRoles = await getUserRoles(c.env.DB, targetId)
  if (!isAdmin(myRoles) && addTargetRoles.includes('admin') && targetId !== user.id) {
    return c.json({ error: '管理者アカウントは変更できません' }, 403)
  }
  await c.env.DB.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').bind(targetId, role).run()
  invalidateAuthUser(targetId); cacheInvalidate(`qtargets:${user.school_id || 1}:`)
  await auditLog(c.env.DB, user.id, 'role_add', `user:${targetId}`, role)
  cacheInvalidate(`stats:${user.school_id || 1}:`)
  await notifyStaffImportant(c, user, `${user.name}先生が${addTarget.name}さんに「${ROLE_LABELS_JA[role] || role}」の権限を付けました`)
  return c.json({ success: true })
})

// ロール削除
admin.delete('/users/:id/roles/:role', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const myRoles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(myRoles)) return c.json({ error: '権限がありません' }, 403)
  const targetId = parseInt(c.req.param('id'))
  const role = c.req.param('role')
  if (!ALL_ROLES.includes(role)) return c.json({ error: 'ロールが正しくありません' }, 400)
  if (!isAdmin(myRoles) && ['admin', 'sub_admin', 'teacher'].includes(role)) {
    return c.json({ error: '先生・管理者権限は変更できません' }, 403)
  }
  const removeTarget = await c.env.DB.prepare('SELECT id, name FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!removeTarget) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  const removeTargetRoles = await getUserRoles(c.env.DB, targetId)
  if (!isAdmin(myRoles) && removeTargetRoles.includes('admin') && targetId !== user.id) {
    return c.json({ error: '管理者アカウントは変更できません' }, 403)
  }
  await c.env.DB.prepare('DELETE FROM user_roles WHERE user_id = ? AND role = ?').bind(targetId, role).run()
  // 権限剥奪時は既存セッションを失効（自分自身は除く）。キャッシュは本人分も即無効化
  if (targetId !== user.id) await revokeSessions(c.env.DB, targetId)
  invalidateAuthUser(targetId)
  await auditLog(c.env.DB, user.id, 'role_remove', `user:${targetId}`, role)
  cacheInvalidate(`stats:${user.school_id || 1}:`)
  await notifyStaffImportant(c, user, `${user.name}先生が${removeTarget.name}さんの「${ROLE_LABELS_JA[role] || role}」の権限を外しました`)
  return c.json({ success: true })
})

// ユーザー削除（個別）
admin.delete('/users/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const myRoles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(myRoles)) return c.json({ error: '権限がありません' }, 403)

  const targetId = parseInt(c.req.param('id'))
  const target = await c.env.DB.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!target) return c.json({ error: 'ユーザーが見つかりません' }, 404)

  const targetRoles = await getUserRoles(c.env.DB, targetId)
  if (!isAdmin(myRoles) && targetRoles.includes('admin')) {
    return c.json({ error: '管理者アカウントは削除できません' }, 403)
  }
  if (targetId === user.id) return c.json({ error: '自分自身は削除できません' }, 400)

  await revokeSessions(c.env.DB, targetId)
  await deleteUsers(c.env.DB, user.school_id || 1, [targetId])
  await auditLog(c.env.DB, user.id, 'user_delete', `user:${targetId}`,
    `名前:${target.name} ログインID:${target.login_id || target.username || ''} 権限:${targetRoles.join(',')}`,
    { targetName: target.name })
  cacheInvalidate(`stats:${user.school_id || 1}:`)
  await notifyStaffImportant(c, user, `${user.name}先生が${target.name}さんのアカウントを削除しました`)
  return c.json({ success: true })
})

// ユーザー停止/復活
admin.post('/users/:id/toggle', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const myRoles = await getUserRoles(c.env.DB, user.id)
  if (!isAdmin(myRoles)) return c.json({ error: '権限がありません' }, 403)
  const targetId = parseInt(c.req.param('id'))
  await c.env.DB.prepare('ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1').run().catch(()=>{})
  const target = await c.env.DB.prepare('SELECT * FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!target) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  if (targetId === user.id) return c.json({ error: '自分自身は停止できません' }, 400)
  const newStatus = target.is_active ? 0 : 1
  await c.env.DB.prepare('UPDATE users SET is_active = ? WHERE id = ?').bind(newStatus, targetId).run()
  if (!newStatus) await revokeSessions(c.env.DB, targetId)
  invalidateAuthUser(targetId)
  await auditLog(c.env.DB, user.id, newStatus ? 'user_activate' : 'user_suspend', `user:${targetId}`)
  await notifyStaffImportant(c, user, `${user.name}先生が${target.name}さんのアカウントを${newStatus ? '復活' : '停止'}しました`)
  return c.json({ success: true, is_active: !!newStatus })
})

// ユーザー一括削除（学年・クラス指定）
admin.post('/users/bulk-delete', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const myRoles = await getUserRoles(c.env.DB, user.id)
  if (!isAdmin(myRoles)) return c.json({ error: '管理者のみ実行できます' }, 403)

  const { grade, class_num } = await c.req.json()
  if (!grade) return c.json({ error: '学年は必須です' }, 400)

  let query = 'SELECT id, name, username FROM users WHERE school_id = ? AND grade = ?'
  let params: any[] = [user.school_id || 1, grade]

  if (class_num) {
    query += ' AND class_num = ?'
    params.push(class_num)
  }

  const targets = await c.env.DB.prepare(query).bind(...params).all<any>()

  if (targets.results.length === 0) {
    return c.json({ error: '該当するユーザーがいません' }, 404)
  }

  // 管理者自身は削除しない
  const toDelete = targets.results.filter((t: any) => t.id !== user.id)
  const ids = toDelete.map((t: any) => t.id)

  if (ids.length === 0) return c.json({ error: '削除できるユーザーがいません' }, 400)

  ids.forEach((id: number) => invalidateAuthUser(id))
  const deletedCount = await deleteUsers(c.env.DB, user.school_id || 1, ids)
  await auditLog(c.env.DB, user.id, 'user_bulk_delete', `grade:${grade}`,
    `${ids.length}人: ${toDelete.map((t: any) => t.name).join('、')}`)
  cacheInvalidate(`stats:${user.school_id || 1}:`)
  await notifyStaffImportant(c, user, `${user.name}先生が${grade}年${class_num ? class_num + '組' : '全クラス'}の${ids.length}人のアカウントを一括削除しました`)

  return c.json({ success: true, deleted: deletedCount, count: deletedCount, users: toDelete })
})

// 登録トークン発行
admin.post('/tokens', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const { role, hours, count } = await c.req.json()
  const allowedRoles = ['student', 'teacher', 'sub_admin', 'captain', 'chairman', 'vice_captain', 'vice_chairman', 'student_council']
  if (role && !allowedRoles.includes(role) && !(role === 'admin' && isAdmin(roles))) {
    return c.json({ error: '指定できないロールです' }, 400)
  }
  if ((role === 'teacher' || role === 'sub_admin') && !isAdmin(roles)) return c.json({ error: '先生・副管理者用招待コードは管理者のみ発行できます' }, 403)
  const safeHours = Math.min(24 * 30, Math.max(1, Number(hours) || 24))
  const expiresAt = new Date(Date.now() + safeHours * 60 * 60 * 1000).toISOString()

  const tokens: string[] = []
  const generateCount = Math.min(count || 1, 100)

  for (let i = 0; i < generateCount; i++) {
    const token = crypto.randomUUID().replace(/-/g, '').substring(0, 12).toUpperCase()
    await c.env.DB.prepare(
      'INSERT INTO registration_tokens (school_id, token, role, expires_at, created_by) VALUES (?, ?, ?, ?, ?)'
    ).bind(user.school_id || 1, token, role || 'student', expiresAt, user.id).run()
    tokens.push(token)
  }

  await auditLog(c.env.DB, user.id, 'token_issue', `role:${role || 'student'}`, `${tokens.length}件`)
  if (role && role !== 'student') {
    await notifyStaffImportant(c, user, `${user.name}先生が「${ROLE_LABELS_JA[role] || role}」用の招待コードを${tokens.length}件発行しました`)
  }
  return c.json({ success: true, tokens, expires_at: expiresAt })
})

// 一括ユーザー生成（生徒）
// 1クラス（旧形式 {year,class_num,count,start_num}）と複数クラス
// （{classes:[{year,class_num,count,start_num}, ...]}）の両方を受ける。
// 3クラス・4クラスなどまとめて生成でき、結果はクラスごとに返す。
admin.post('/bulk-create/students', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const body = await c.req.json().catch(() => ({}))
  const { password } = body
  if (!password || String(password).length < 8 || String(password).length > 200) return c.json({ error: '初期パスワードを8文字以上で指定してください' }, 400)

  const rawClasses = Array.isArray(body.classes) && body.classes.length
    ? body.classes
    : [{ year: body.year, class_num: body.class_num, count: body.count, start_num: body.start_num }]
  if (rawClasses.length > 12) return c.json({ error: '一度に生成できるのは12クラスまでです' }, 400)

  // 日本の学校年度（4月始まり）で、入学年度から現在の学年を逆算する。
  // 例: 2026年度（2026年4月〜2027年3月）に2024年度入学なら3年生。
  const nowJst = new Date(Date.now() + 9 * 60 * 60 * 1000)
  const currentSchoolYear = nowJst.getUTCMonth() >= 3 ? nowJst.getUTCFullYear() : nowJst.getUTCFullYear() - 1
  const classes: { year: number; grade: number; class_num: number; count: number; start_num: number }[] = []
  let totalRequested = 0
  for (const raw of rawClasses) {
    const year = Number(raw?.year)
    const classNum = Number(raw?.class_num)
    const count = Number(raw?.count)
    const startNum = raw?.start_num === undefined || raw?.start_num === null || raw?.start_num === '' ? 1 : Number(raw.start_num)
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return c.json({ error: '入学年度は2000〜2100で指定してください' }, 400)
    const grade = currentSchoolYear - year + 1
    if (grade < 1 || grade > 12) return c.json({ error: `${year}年度入学は現在の学年が範囲外です（${currentSchoolYear}年度で${grade}年生）` }, 400)
    if (!Number.isInteger(classNum) || classNum < 1 || classNum > 30) return c.json({ error: '組は1〜30で指定してください' }, 400)
    if (!Number.isInteger(count) || count < 1 || count > 200) return c.json({ error: '人数は1クラスあたり1〜200で指定してください' }, 400)
    if (!Number.isInteger(startNum) || startNum < 1 || startNum + count - 1 > 999) return c.json({ error: '開始番号と人数の合計が大きすぎます' }, 400)
    totalRequested += count
    classes.push({ year, grade, class_num: classNum, count, start_num: startNum })
  }
  if (totalRequested > 1000) return c.json({ error: '一度に生成できるのは合計1000人までです' }, 400)

  const schoolId = user.school_id || 1
  const hash = await hashPassword(String(password))
  const createdAll: string[] = []
  const results: any[] = []

  for (const cls of classes) {
    const yearShort = String(cls.year).slice(-2)
    const created: string[] = []
    let skipped = 0
    for (let i = 0; i < cls.count; i++) {
      const num = cls.start_num + i
      const username = `${yearShort}${String(cls.class_num).padStart(1, '0')}${String(num).padStart(2, '0')}`
      const displayName = `${cls.grade}年 ${cls.class_num}組${num}番`
      try {
        const dup = await c.env.DB.prepare(
          'SELECT id FROM users WHERE school_id = ? AND (username = ? OR login_id = ?)'
        ).bind(schoolId, username, username).first<any>()
        if (dup) { skipped++; continue }
        const result = await c.env.DB.prepare(
          'INSERT INTO users (school_id, username, password_hash, login_id, role, name, grade, entrance_year, class_num, number, must_change_password) VALUES (?, ?, ?, ?, "student", ?, ?, ?, ?, ?, 1)'
        ).bind(schoolId, username, hash, username, displayName, cls.grade, cls.year, cls.class_num, num).run()
        if (result.meta?.changes && result.meta.last_row_id) {
          await c.env.DB.prepare(
            'INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, "student")'
          ).bind(result.meta.last_row_id).run()
          created.push(username)
        } else {
          skipped++
        }
      } catch (e) { skipped++ }
    }
    createdAll.push(...created)
    results.push({
      year: cls.year,
      grade: cls.grade,
      class_num: cls.class_num,
      start_num: cls.start_num,
      requested: cls.count,
      created_count: created.length,
      skipped,
      created,
    })
  }

  cacheInvalidate(`stats:${schoolId}:`)
  return c.json({ success: true, created: createdAll, count: createdAll.length, requested: totalRequested, results })
})

// 一括ユーザー生成（先生）
admin.post('/bulk-create/teachers', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '管理者のみ実行できます' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isAdmin(roles)) return c.json({ error: '管理者のみ実行できます' }, 403)

  const { count, password } = await c.req.json()
  if (!password || String(password).length < 8 || String(password).length > 200) return c.json({ error: '初期パスワードを8文字以上で指定してください' }, 400)
  if (!Number.isInteger(count) || count < 1 || count > 100) return c.json({ error: '人数は1〜100で指定してください' }, 400)
  const defaultPass = String(password)
  const hash = await hashPassword(defaultPass)
  const created: string[] = []

  const maxTeacher = await c.env.DB.prepare(
    "SELECT username FROM users WHERE school_id = ? AND username LIKE 'T%' ORDER BY username DESC LIMIT 1"
  ).bind(user.school_id || 1).first<any>()
  let startNum = 1
  if (maxTeacher) {
    const n = parseInt(maxTeacher.username.replace('T', ''))
    if (!isNaN(n)) startNum = n + 1
  }

  for (let i = 0; i < count; i++) {
    const username = `T${String(startNum + i).padStart(3, '0')}`
    const displayName = `${username} 先生`
    try {
      const dup = await c.env.DB.prepare(
        'SELECT id FROM users WHERE school_id = ? AND (username = ? OR login_id = ?)'
      ).bind(user.school_id || 1, username, username).first<any>()
      if (dup) continue
      const result = await c.env.DB.prepare(
        'INSERT INTO users (school_id, username, password_hash, login_id, role, name, must_change_password) VALUES (?, ?, ?, ?, "teacher", ?, 1)'
      ).bind(user.school_id || 1, username, hash, username, displayName).run()
      if (result.meta?.changes && result.meta.last_row_id) {
        await c.env.DB.prepare(
          'INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, "teacher")'
        ).bind(result.meta.last_row_id).run()
        created.push(username)
      }
    } catch (e) {}
  }

  cacheInvalidate(`stats:${user.school_id || 1}:`)
  return c.json({ success: true, created, count: created.length })
})

// 統計情報
// 以前は集計クエリ5件を直列に投げていて、D1へのHTTPS往復5回分待たされていた。
// 1クエリ（UNION ALL）にまとめ、学校ごとに60秒キャッシュして開く速度を上げる。
admin.get('/stats', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  const schoolId = user.school_id || 1
  const stats = await cached(`stats:${schoolId}:`, 60_000, async () => {
    const rows = await c.env.DB.prepare(
      `SELECT 'total' AS kind, '' AS label, COUNT(*) AS cnt FROM users WHERE school_id = ?
       UNION ALL
       SELECT 'role', ur.role, COUNT(*) FROM user_roles ur JOIN users u ON u.id = ur.user_id
         WHERE u.school_id = ? GROUP BY ur.role
       UNION ALL
       SELECT 'club', club, COUNT(*) FROM users
         WHERE school_id = ? AND club IS NOT NULL AND club != '' GROUP BY club
       UNION ALL
       SELECT 'committee', committee, COUNT(*) FROM users
         WHERE school_id = ? AND committee IS NOT NULL AND committee != '' GROUP BY committee
       UNION ALL
       SELECT 'grade', CAST(grade AS TEXT), COUNT(*) FROM users
         WHERE school_id = ? AND grade IS NOT NULL GROUP BY grade`
    ).bind(schoolId, schoolId, schoolId, schoolId, schoolId).all<any>()
    const out: any = { total: 0, byRole: [], byClub: [], byCommittee: [], byGrade: [] }
    for (const r of rows.results || []) {
      if (r.kind === 'total') out.total = r.cnt || 0
      else if (r.kind === 'role') out.byRole.push({ role: r.label, cnt: r.cnt })
      else if (r.kind === 'club') out.byClub.push({ club: r.label, cnt: r.cnt })
      else if (r.kind === 'committee') out.byCommittee.push({ committee: r.label, cnt: r.cnt })
      else if (r.kind === 'grade') out.byGrade.push({ grade: Number(r.label), cnt: r.cnt })
    }
    out.byClub.sort((a: any, b: any) => b.cnt - a.cnt)
    out.byCommittee.sort((a: any, b: any) => b.cnt - a.cnt)
    out.byGrade.sort((a: any, b: any) => a.grade - b.grade)
    return out
  })
  return c.json(stats)
})

// 存在するクラス一覧
admin.get('/classes', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const result = await c.env.DB.prepare(
    'SELECT DISTINCT grade, class_num FROM users WHERE school_id = ? AND grade IS NOT NULL AND class_num IS NOT NULL ORDER BY grade, class_num'
  ).bind(user.school_id || 1).all<any>()
  return c.json({ classes: result.results || [] })
})

// システム診断
admin.get('/diagnose', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const checks: any[] = []

  try {
    await c.env.DB.prepare('SELECT 1').first()
    checks.push({ name: 'データベース', status: 'ok', message: '正常' })
  } catch (e) {
    checks.push({ name: 'データベース', status: 'error', message: 'DB接続エラー' })
  }

  const expiredSessions = await c.env.DB.prepare(
    'SELECT COUNT(*) as cnt FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.school_id = ? AND s.expires_at < datetime("now")'
  ).bind(user.school_id || 1).first<any>()
  checks.push({ name: '期限切れセッション', status: 'info', message: `${expiredSessions?.cnt || 0}件` })

  const expiredPosts = await c.env.DB.prepare(
    'SELECT COUNT(*) as cnt FROM posts WHERE school_id = ? AND expires_at < datetime("now")'
  ).bind(user.school_id || 1).first<any>()
  checks.push({ name: '期限切れ投稿', status: 'info', message: `${expiredPosts?.cnt || 0}件（自動削除対象）` })

  const expiredQuestions = await c.env.DB.prepare(
    'SELECT COUNT(*) as cnt FROM questions WHERE school_id = ? AND expires_at < datetime("now")'
  ).bind(user.school_id || 1).first<any>()
  checks.push({ name: '期限切れ質問', status: 'info', message: `${expiredQuestions?.cnt || 0}件（自動削除対象）` })

  // クリーンアップ（自校分だけ）
  await c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < datetime("now") AND user_id IN (SELECT id FROM users WHERE school_id = ?)').bind(user.school_id || 1).run()
  await c.env.DB.prepare('DELETE FROM posts WHERE school_id = ? AND expires_at IS NOT NULL AND expires_at < datetime("now")').bind(user.school_id || 1).run()
  await c.env.DB.prepare('DELETE FROM questions WHERE school_id = ? AND expires_at IS NOT NULL AND expires_at < datetime("now")').bind(user.school_id || 1).run()

  checks.push({ name: 'クリーンアップ', status: 'ok', message: '期限切れデータを削除しました' })

  return c.json({ status: 'ok', checks, timestamp: new Date().toISOString() })
})

// ヘルスチェック（システム状態は先生だけ。生徒・未ログインには返さない）
admin.get('/health', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  const start = Date.now()
  const schoolId = user.school_id || 1
  try {
    const showStatus = await cached(`health:${schoolId}:`, 60_000, async () => {
      await c.env.DB.prepare('SELECT 1').first()
      try {
        const row = await c.env.DB.prepare(
          "SELECT value FROM admin_settings WHERE school_id = ? AND key='show_system_status'"
        ).bind(schoolId).first<any>()
        return row?.value === 'true'
      } catch (e: any) {
        if (e?.code === 'd1_limit') throw e
        return false
      }
    })
    return c.json({
      status: 'ok',
      db: 'connected',
      show_system_status: showStatus,
      server_time: new Date().toISOString(),
      response_ms: Date.now() - start
    })
  } catch {
    return c.json({
      status: 'error',
      db: 'disconnected',
      show_system_status: false,
      server_time: new Date().toISOString(),
      response_ms: Date.now() - start
    }, 500)
  }
})

// 互換性: diagnosticsエイリアス
admin.get('/diagnostics', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const checks: any[] = []

  // DB基本
  try {
    await c.env.DB.prepare('SELECT 1').first()
    checks.push({ name: 'データベース接続', status: 'ok', message: '正常' })
  } catch { checks.push({ name: 'データベース接続', status: 'error', message: '接続エラー' }) }

  // 全テーブルチェック
  // 自校分の件数だけ数える（他校の規模を見せない）
  const scopedTables: Record<string, string> = {
    users: 'SELECT COUNT(*) as cnt FROM users WHERE school_id = ?',
    posts: 'SELECT COUNT(*) as cnt FROM posts WHERE school_id = ?',
    messages: 'SELECT COUNT(*) as cnt FROM messages WHERE school_id = ?',
    message_threads: 'SELECT COUNT(*) as cnt FROM message_threads WHERE school_id = ?',
    notifications: 'SELECT COUNT(*) as cnt FROM notifications WHERE school_id = ?',
    surveys: 'SELECT COUNT(*) as cnt FROM surveys WHERE school_id = ?',
    questions: 'SELECT COUNT(*) as cnt FROM questions WHERE school_id = ?',
    pe_checklist_items: 'SELECT COUNT(*) as cnt FROM pe_checklist_items WHERE school_id = ?',
    files: 'SELECT COUNT(*) as cnt FROM files WHERE school_id = ?',
    admin_settings: 'SELECT COUNT(*) as cnt FROM admin_settings WHERE school_id = ?',
    profile_change_requests: 'SELECT COUNT(*) as cnt FROM profile_change_requests WHERE school_id = ?',
  }
  const tables = Object.keys(scopedTables)
  let tableOk = 0, tableNg = 0
  for (const t of tables) {
    try {
      const r = await c.env.DB.prepare(scopedTables[t]).bind(user.school_id || 1).first<any>()
      checks.push({ name: `テーブル: ${t}`, status: 'ok', message: `${r?.cnt || 0}件` })
      tableOk++
    } catch { checks.push({ name: `テーブル: ${t}`, status: 'error', message: '存在しません' }); tableNg++ }
  }
  checks.push({ name: 'テーブル整合性', status: tableNg === 0 ? 'ok' : 'error', message: `${tableOk}/${tables.length} OK, ${tableNg} NG` })

  // クリーンアップ統計
  const expiredSessions = await c.env.DB.prepare('SELECT COUNT(*) as cnt FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.school_id = ? AND s.expires_at < datetime("now")').bind(user.school_id || 1).first<any>()
  checks.push({ name: '期限切れセッション', status: 'info', message: `${expiredSessions?.cnt || 0}件` })
  const expiredPosts = await c.env.DB.prepare('SELECT COUNT(*) as cnt FROM posts WHERE school_id = ? AND expires_at < datetime("now")').bind(user.school_id || 1).first<any>()
  checks.push({ name: '期限切れ投稿', status: 'info', message: `${expiredPosts?.cnt || 0}件` })
  const expiredQuestions = await c.env.DB.prepare('SELECT COUNT(*) as cnt FROM questions WHERE school_id = ? AND expires_at < datetime("now")').bind(user.school_id || 1).first<any>()
  checks.push({ name: '期限切れ質問', status: 'info', message: `${expiredQuestions?.cnt || 0}件` })

  // ユーザー統計
  const userStats = await c.env.DB.prepare(
    'SELECT role, COUNT(*) as cnt FROM users WHERE school_id = ? GROUP BY role'
  ).bind(user.school_id || 1).all<any>()
  const roleSummary = userStats.results.map(r => `${r.role}:${r.cnt}`).join(', ')
  checks.push({ name: 'ユーザー数', status: 'info', message: roleSummary || 'データなし' })

  // JMA天気API
  try {
    const jmaRes = await fetch('https://www.jma.go.jp/bosai/forecast/data/forecast/110000.json', { signal: AbortSignal.timeout(5000) })
    if (jmaRes.ok) {
      const jmaData = await jmaRes.json()
      const ok = Array.isArray(jmaData) && jmaData.length > 0 && jmaData[0]?.publishingOffice
      checks.push({ name: 'JMA天気API', status: ok ? 'ok' : 'error', message: ok ? `${jmaData[0].publishingOffice} 取得OK` : '応答が不正' })
    } else {
      checks.push({ name: 'JMA天気API', status: 'error', message: `HTTP ${jmaRes.status}` })
    }
  } catch { checks.push({ name: 'JMA天気API', status: 'error', message: 'タイムアウト/接続失敗' }) }

  // JMA警報API
  try {
    const warnRes = await fetch('https://www.jma.go.jp/bosai/warning/data/warning/110000.json', { signal: AbortSignal.timeout(5000) })
    checks.push({ name: 'JMA警報API', status: warnRes.ok ? 'ok' : 'error', message: warnRes.ok ? '取得OK' : `HTTP ${warnRes.status}` })
  } catch { checks.push({ name: 'JMA警報API', status: 'error', message: 'タイムアウト/接続失敗' }) }

  // Open-Meteo API（サーバーIPがレート制限されるため診断対象外）

  // 環境変数
  const envOk = !!c.env.DB
  checks.push({ name: '環境変数(DB)', status: envOk ? 'ok' : 'error', message: envOk ? '設定済み' : '未設定' })

  // サーバー時刻
  const now = new Date()
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '不明'
  checks.push({ name: 'サーバー時刻', status: 'info', message: `${now.toISOString()} (${tz})` })

  checks.push({ name: '診断日時', status: 'info', message: new Date().toLocaleString('ja-JP') })

  // クリーンアップ（自校分だけ）
  await c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < datetime("now") AND user_id IN (SELECT id FROM users WHERE school_id = ?)').bind(user.school_id || 1).run()
  await c.env.DB.prepare('DELETE FROM posts WHERE school_id = ? AND expires_at IS NOT NULL AND expires_at < datetime("now")').bind(user.school_id || 1).run()
  await c.env.DB.prepare('DELETE FROM questions WHERE school_id = ? AND expires_at IS NOT NULL AND expires_at < datetime("now")').bind(user.school_id || 1).run()

  return c.json({ status: 'ok', checks, timestamp: new Date().toISOString() })
})

// 投稿管理一覧
admin.get('/posts', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const allPosts = await c.env.DB.prepare(
    'SELECT p.*, u.name as author_name FROM posts p JOIN users u ON p.author_id = u.id AND u.school_id = p.school_id WHERE p.school_id = ? ORDER BY p.created_at DESC LIMIT 200'
  ).bind(user.school_id || 1).all<any>()

  return c.json({ posts: allPosts.results })
})

// 投稿一括削除
admin.post('/posts/bulk-delete', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  const { ids } = await c.req.json()
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((i: any) => Number.isInteger(i))) return c.json({ error: '対象が指定されていません' }, 400)
  const placeholders = ids.map(() => '?').join(',')
  await c.env.DB.prepare(`DELETE FROM posts WHERE school_id = ? AND category != 'bulletin' AND id IN (${placeholders})`).bind(user.school_id || 1, ...ids).run()
  await auditLog(c.env.DB, user.id, 'post_bulk_delete', '', `${ids.length}件`)
  await notifyStaffImportant(c, user, `${user.name}先生が投稿を${ids.length}件一括削除しました`)
  return c.json({ success: true, deleted: ids.length })
})

// パスワード変更（先生・管理者がユーザーのパスワード変更。先生同士も可、管理者は先生から変更不可）
admin.post('/users/:id/change-password', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  const targetId = parseInt(c.req.param('id'))
  const target = await c.env.DB.prepare('SELECT id, name, username, login_id FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!target) return c.json({ error: 'ユーザーが見つかりません' }, 404)
  const targetRoles = await getUserRoles(c.env.DB, targetId)
  if (!isAdmin(roles) && targetRoles.includes('admin')) {
    return c.json({ error: '管理者のパスワードは変更できません' }, 403)
  }
  const { password } = await c.req.json()
  if (!password || String(password).length < 8 || String(password).length > 200) return c.json({ error: 'パスワードは8文字以上200文字以内' }, 400)
  const weak = weakPasswordReason(String(password)); if (weak) return c.json({ error: weak }, 400)
  const hash = await hashPassword(password)
  if (targetId !== user.id) {
    await c.env.DB.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').bind(hash, targetId).run()
  } else {
    await c.env.DB.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').bind(hash, targetId).run()
  }
  if (targetId !== user.id) await revokeSessions(c.env.DB, targetId)
  const selfChange = targetId === user.id
  const staffTarget = isStaffTarget(targetRoles)
  await auditLog(c.env.DB, user.id,
    selfChange ? 'password_change' : (staffTarget ? 'user_password_change' : 'student_password_change'),
    `user:${targetId}`,
    selfChange ? '自分のパスワードを変更'
      : staffTarget ? `${user.name}先生が${target.name}先生のパスワードを変更しました`
      : `${user.name}先生が${target.name}さんのパスワードを変更しました`,
    { targetName: target.name, schoolId: user.school_id || 1 })
  if (!selfChange) { clearLoginGuardByIdentifier([target.username, target.login_id, target.name]); await notifyTeacherPasswordChange(c, user, target, targetRoles) }
  return c.json({ success: true })
})

// 通知設定取得
admin.get('/notifications/settings', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const settings = await c.env.DB.prepare(
    'SELECT * FROM notification_settings WHERE user_id = ?'
  ).bind(user.id).first<any>()

  return c.json({ settings })
})

// 通知設定更新（送られてきた項目だけ更新するマージ方式）
// 以前は未指定項目を0にし、購読も未指定だとNULLで消していたため、
// 通知オン操作のたびに他の通知種別が切れたり、購読が消えたりしていた。
admin.put('/notifications/settings', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const body = await c.req.json().catch(() => ({}))
  const { push_subscription, old_endpoint } = body

  const existing = await c.env.DB.prepare('SELECT * FROM notification_settings WHERE user_id = ?').bind(user.id).first<any>()
  if (!existing) {
    await c.env.DB.prepare('INSERT INTO notification_settings (user_id) VALUES (?)').bind(user.id).run()
  }

  const updates: string[] = []
  const params: any[] = []
  for (const key of ['push_enabled', 'disaster_enabled', 'club_post_enabled', 'committee_post_enabled', 'school_notice_enabled', 'message_enabled']) {
    if (body[key] !== undefined) { updates.push(`${key} = ?`); params.push(body[key] ? 1 : 0) }
  }

  // 購読の追加・差し替え（複数端末をJSON配列で保持、最大5台）
  if (push_subscription || old_endpoint) {
    let subs = parseSubs(existing?.push_subscription)
    if (old_endpoint) subs = subs.filter((x: any) => x.endpoint !== old_endpoint)
    if (push_subscription) {
      let newSub: any
      try { newSub = typeof push_subscription === 'string' ? JSON.parse(push_subscription) : push_subscription } catch { newSub = null }
      if (!newSub || typeof newSub.endpoint !== 'string' || !isValidPushEndpoint(newSub.endpoint) ||
          newSub.endpoint.length > 1000 || JSON.stringify(newSub).length > 4096) {
        return c.json({ error: '通知設定が正しくありません' }, 400)
      }
      const idx = subs.findIndex((x: any) => x.endpoint === newSub.endpoint)
      if (idx >= 0) subs[idx] = newSub
      else subs.push(newSub)
      subs = subs.slice(-5)
    }
    updates.push('push_subscription = ?')
    params.push(subs.length > 0 ? JSON.stringify(subs) : null)
  }

  if (updates.length) {
    params.push(user.id)
    await c.env.DB.prepare(
      `UPDATE notification_settings SET ${updates.join(', ')}, updated_at = datetime('now') WHERE user_id = ?`
    ).bind(...params).run()
  }

  const after = await c.env.DB.prepare('SELECT push_subscription FROM notification_settings WHERE user_id = ?').bind(user.id).first<any>()
  return c.json({ success: true, devices: parseSubs(after?.push_subscription).length })
})


// 個別通知送信（先生・副管理者・管理者から特定ユーザーの端末へ）
admin.post('/notifications/send-to-user', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  if (!rateLimit(`directnotif:${user.id}`, 60, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  try {
    const body = await c.req.json().catch(() => ({}))
    const targetId = parseInt(body.user_id)
    const title = String(body.title || '').trim() || '先生からのお知らせ'
    const message = String(body.body ?? body.message ?? '').trim()
    if (!targetId) return c.json({ error: '送信先を選んでください' }, 400)
    if (title.length > 100 || !message || message.length > 1000) {
      return c.json({ error: 'タイトル100文字以内・内容1〜1000文字で入力してください' }, 400)
    }
    // 他校ユーザーには送れない（他校ID指定は即遮断して記録）
    if (await hasCrossSchoolUserIds(c, user, [targetId], 'direct_notification')) {
      return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
    }
    const target = await c.env.DB.prepare('SELECT id, name FROM users WHERE id = ? AND school_id = ?')
      .bind(targetId, user.school_id || 1).first<any>()
    if (!target) return c.json({ error: 'ユーザーが見つかりません' }, 404)

    await c.env.DB.prepare(
      "INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'staff_notice', ?, ?, ?)"
    ).bind(user.school_id || 1, target.id, title, message, user.id).run()
    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')

    // プッシュ通知（対象ユーザーの端末のみ）
    let pushDevices = 0
    const pushRow = await c.env.DB.prepare(
      "SELECT ns.user_id, ns.push_subscription FROM notification_settings ns JOIN users u ON u.id = ns.user_id WHERE ns.user_id = ? AND u.school_id = ? AND ns.push_enabled = 1 AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''"
    ).bind(target.id, user.school_id || 1).first<any>().catch(() => null)
    if (pushRow) {
      try { const parsed = JSON.parse(pushRow.push_subscription); pushDevices = Array.isArray(parsed) ? parsed.length : 1 } catch {}
      const payload = JSON.stringify({ title, body: message, type: 'staff_notice' })
      Promise.allSettled([pushToSubs(pushRow, payload, c.env.DB)]).catch(() => {})
    }

    await auditLog(c.env.DB, user.id, 'direct_notification', `user:${target.id}`,
      `${user.name}先生が${target.name}さんに個別通知を送信しました「${title}」${message}`,
      { targetName: target.name, schoolId: user.school_id || 1 })
    return c.json({ success: true, sent: 1, pushDevices, target: { id: target.id, name: target.name } })
  } catch (e: any) {
    console.error('[directNotification]', e)
    return c.json({ error: '送信に失敗しました' }, 500)
  }
})

// 全体通知送信
admin.post('/notifications/broadcast', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  if (!rateLimit(`broadcast:${user.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  try {
    const { title, body, type } = await c.req.json()
    if (type && !['normal', 'school_notice', 'disaster', 'important'].includes(type)) return c.json({ error: '通知の種類が正しくありません' }, 400)
    if (!title || String(title).length > 200 || String(body || '').length > 2000) {
      return c.json({ error: 'タイトル200文字以内・本文2000文字以内で入力してください' }, 400)
    }
    const allUsers = await c.env.DB.prepare('SELECT id FROM users WHERE school_id = ?').bind(user.school_id || 1).all<any>()

    const pushUsers = await c.env.DB.prepare(
      "SELECT ns.user_id, ns.push_subscription FROM notification_settings ns JOIN users u ON u.id = ns.user_id WHERE u.school_id = ? AND ns.push_enabled = 1 AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''"
    ).bind(user.school_id || 1).all<any>()

    const payload = JSON.stringify({ title, body, type: type || 'normal' })

    // DB通知の作成（全ユーザー分を一括で非同期実行）
    await Promise.all(allUsers.results.map(u =>
      c.env.DB.prepare(
        'INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(user.school_id || 1, u.id, type || 'normal', title, body, user.id).run()
    ))

    // プッシュ通知は非同期で送信（レスポンスを待たない）
    const pushLen = pushUsers.results.length
    Promise.allSettled(pushUsers.results.map(pu => pushToSubs(pu, payload, c.env.DB))).catch(() => {})

    cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
    await auditLog(c.env.DB, user.id, 'broadcast', '', String(title).slice(0, 100), { schoolId: user.school_id || 1 })
    return c.json({ success: true, sent: allUsers.results.length, pushSent: pushLen })
  } catch (e: any) {
    console.error('[broadcast]', e)
    return c.json({ error: '配信に失敗しました' }, 500)
  }
})

async function pushToSubs(subRow: any, payload: string, db?: any) {
  return sendPushToRow(db, subRow, payload)
}

// プッシュ通知テスト送信（自分の端末だけ。endpoint指定でこの端末だけにも送れる）
admin.post('/notifications/test', async (c) => {
  try {
    const user = await getUser(c)
    if (!user) return c.json({ error: 'ログインが必要です' }, 401)

    if (!vapidPublicKey || !vapidPrivateKey) {
      return c.json({ error: 'サーバーでVAPID鍵が設定されていません。運営管理者に連絡してください' })
    }

    if (!rateLimit(`testpush:${user.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
    const body = await c.req.json().catch(() => ({}))
    const onlyEndpoint = typeof body?.endpoint === 'string' ? body.endpoint : ''

    const row = await c.env.DB.prepare(
      'SELECT user_id, push_enabled, push_subscription FROM notification_settings WHERE user_id = ?'
    ).bind(user.id).first<any>()

    if (!row || !row.push_enabled) {
      return c.json({ error: 'プッシュ通知がオフになっています。設定でオンにしてください', devices: 0 })
    }
    let subs = parseSubs(row.push_subscription)
    if (onlyEndpoint) subs = subs.filter((x: any) => x.endpoint === onlyEndpoint)
    if (!subs.length) {
      return c.json({ error: 'この端末はまだ通知に登録されていません。設定でプッシュ通知をオンにし直してください', devices: 0 })
    }

    const payload = JSON.stringify({ title: 'テスト通知', body: 'プッシュ通知は正常に動作しています', type: 'normal', url: '/#/settings' })
    const r = await sendPushToRow(c.env.DB, row, payload, onlyEndpoint || undefined)
    const parts = [`${r.sent}台のデバイスに送信しました`]
    if (r.removed > 0) parts.push(`${r.removed}台は期限切れのため登録を消しました（アプリを開き直すと再登録されます）`)
    if (r.failed > 0) parts.push(`${r.failed}台は送信に失敗しました`)
    return c.json({ success: r.sent > 0, message: parts.join('。'), sent: r.sent, failed: r.failed, removed: r.removed, devices: r.total })
  } catch (e: any) {
    console.error('testPush error:', e)
    return c.json({ error: 'テスト送信に失敗しました' }, 500)
  }
})


// 自分通知一覧
admin.get('/notifications/self', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const notifs = await c.env.DB.prepare(
    "SELECT * FROM notifications WHERE user_id = ? AND type = 'self' ORDER BY scheduled_at ASC, created_at DESC"
  ).bind(user.id).all<any>()
  return c.json({ notifications: notifs.results })
})

// 自分通知
admin.post('/notifications/self', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  if (!rateLimit(`selfnotif:${user.id}`, 60, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { message, scheduled_at } = await c.req.json()
  if (!message || String(message).length > 500) return c.json({ error: 'メッセージを500文字以内で入力してください' }, 400)

  await c.env.DB.prepare(
    'INSERT INTO notifications (school_id, user_id, type, title, body, scheduled_at, created_by) VALUES (?, ?, "self", ?, ?, ?, ?)'
  ).bind(user.school_id || 1, user.id, message, '', scheduled_at || null, user.id).run()

  // 即時送信かつプッシュ通知が有効ならWeb Pushを送る
  if (!scheduled_at) {
    const subRow = await c.env.DB.prepare(
      "SELECT push_subscription FROM notification_settings WHERE user_id = ? AND push_enabled = 1 AND push_subscription IS NOT NULL AND push_subscription != ''"
    ).bind(user.id).first<any>()
    if (subRow) await pushToSubs(subRow, JSON.stringify({ title: message, body: '', type: 'self' })).catch(() => {})
  }

  return c.json({ success: true })
})

// 自分通知削除（自分の type='self' の通知のみ）
admin.delete('/notifications/self/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const id = parseInt(c.req.param('id'))
  const result = await c.env.DB.prepare(
    "DELETE FROM notifications WHERE id = ? AND user_id = ? AND type = 'self'"
  ).bind(id, user.id).run()
  if (!result.meta?.changes) return c.json({ error: '見つかりません' }, 404)

  return c.json({ success: true, id })
})

// プロフィール更新許可
admin.post('/users/:id/allow-profile-edit', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const targetId = parseInt(c.req.param('id'))
  const { expires_at } = await c.req.json()
  const permTarget = await c.env.DB.prepare('SELECT id FROM users WHERE id = ? AND school_id = ?').bind(targetId, user.school_id || 1).first<any>()
  if (!permTarget) return c.json({ error: 'ユーザーが見つかりません' }, 404)

  await c.env.DB.prepare(
    'INSERT OR REPLACE INTO profile_edit_permissions (school_id, user_id, granted_by, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(user.school_id || 1, targetId, user.id, expires_at || null).run()

  return c.json({ success: true })
})

// プロフィール更新許可一覧
admin.get('/profile-edit-permissions', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const perms = await c.env.DB.prepare(`
    SELECT pep.*, u.name as user_name, u.username, g.name as granted_by_name
    FROM profile_edit_permissions pep
    JOIN users u ON pep.user_id = u.id AND u.school_id = pep.school_id
    JOIN users g ON pep.granted_by = g.id AND g.school_id = pep.school_id
    WHERE pep.school_id = ?
    ORDER BY pep.created_at DESC
  `).bind(user.school_id || 1).all<any>()

  return c.json({ permissions: perms.results })
})

// 自分のプロフィール更新
admin.put('/profile', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const body = await c.req.json()
  const { name, bio, avatar_url, password, current_password, club, committee, class_num, number, grade, username, login_id } = body
  for (const [v, max, label] of [[name, 50, '名前'], [bio, 500, '自己紹介'], [club, 50, '部活動'], [committee, 50, '委員会'], [username, 50, 'ユーザー名'], [login_id, 50, 'ログインID'], [avatar_url, 200, 'アバター']] as const) {
    const err = checkLen(v, max, label)
    if (err) return c.json({ error: err }, 400)
  }
  if (await hasLoginCollision(c.env.DB, user.school_id || 1, user.id, [username, login_id])) {
    return c.json({ error: 'そのログインIDは同じ学校の他のユーザーが使っています' }, 400)
  }
  if (avatar_url && !(await isOwnSchoolFileUrl(c.env.DB, avatar_url, user.school_id || 1))) {
    return c.json({ error: 'アバター画像が正しくありません' }, 400)
  }
  if (password) {
    if (String(password).length < 8 || String(password).length > 200) return c.json({ error: 'パスワードは8文字以上200文字以内' }, 400)
    if (!current_password) return c.json({ error: '現在のパスワードを入力してください' }, 400)
    const me = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first<any>()
    const okPw = await verifyPassword(String(current_password), me?.password_hash || '')
    if (!okPw) return c.json({ error: '現在のパスワードが違います' }, 401)
  }

  const roles = await getUserRoles(c.env.DB, user.id)
  // 生徒がこの経路で名前・ログインIDを直接変えると、先生の承認制と
  // 「ログインIDは変更できません」を迂回してなりすましに使えるため禁止する。
  // 名前等の変更は /api/auth/profile の承認リクエスト経由のみ。
  if (!isStaff(roles)) {
    if ((name !== undefined && String(name) !== String(user.name || '')) ||
        (username !== undefined && String(username) !== String(user.username || '')) ||
        (login_id !== undefined && String(login_id) !== String(user.login_id || ''))) {
      return c.json({ error: '名前・ログインIDは直接変更できません。プロフィール編集から変更を申請してください' }, 403)
    }
  }
  if (name !== undefined && String(name) !== String(user.name || '') &&
      await hasImpersonationName(c.env.DB, user.school_id || 1, user.id, name)) {
    return c.json({ error: 'その名前は使えません（先生・管理者や他のユーザーのログインIDと同じ名前にはできません）' }, 400)
  }
  const sensitiveFields = [club, committee, class_num, number, grade]
  const hasSensitive = sensitiveFields.some(f => f !== undefined)

  if (hasSensitive) {
    if (!isStaff(roles)) {
      const perm = await c.env.DB.prepare(
        'SELECT * FROM profile_edit_permissions WHERE user_id = ? AND (expires_at IS NULL OR expires_at > datetime("now"))'
      ).bind(user.id).first()
      if (!perm) return c.json({ error: '変更の許可が必要です' }, 403)
    }
  }

  let fields: string[] = ['updated_at = datetime("now")']
  let params: any[] = []

  if (name !== undefined) { fields.push('name = ?'); params.push(name) }
  if (bio !== undefined) { fields.push('bio = ?'); params.push(bio) }
  if (avatar_url !== undefined) { fields.push('avatar_url = ?'); params.push(avatar_url) }
  if (club !== undefined) { fields.push('club = ?'); params.push(club) }
  if (committee !== undefined) { fields.push('committee = ?'); params.push(committee) }
  if (class_num !== undefined) { fields.push('class_num = ?'); params.push(class_num) }
  if (number !== undefined) { fields.push('number = ?'); params.push(number) }
  if (grade !== undefined) { fields.push('grade = ?'); params.push(grade) }
  if (username !== undefined) { fields.push('username = ?'); params.push(username) }
  if (login_id !== undefined) { fields.push('login_id = ?'); params.push(login_id) }

  if (password) {
    const hash = await hashPassword(password)
    fields.push('password_hash = ?')
    params.push(hash)
  }

  params.push(user.id)
  await c.env.DB.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).bind(...params).run()
  if (password) {
    const sid = getCookie(c, 'session')
    await revokeSessions(c.env.DB, user.id, sid ? await hashSessionId(sid) : undefined)
    await auditLog(c.env.DB, user.id, 'password_change', `user:${user.id}`, '自分のパスワードを変更', { schoolId: user.school_id || 1 })
  }
  invalidateAuthUser(user.id)

  const updated = await c.env.DB.prepare(
    'SELECT id, username, login_id, role, name, grade, class_num, number, club, committee, subject, is_homeroom, homeroom_class, homeroom_year, avatar_url, bio FROM users WHERE id = ?'
  ).bind(user.id).first()

  return c.json({ success: true, user: updated })
})

// 教員一覧
admin.get('/teachers', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const teachers = await c.env.DB.prepare(
    "SELECT id, name, subject, is_homeroom, homeroom_class, homeroom_year FROM users WHERE school_id = ? AND id IN (SELECT user_id FROM user_roles WHERE role IN ('teacher', 'admin')) ORDER BY name"
  ).bind(user.school_id || 1).all<any>()

  return c.json({ teachers: teachers.results })
})

// 複数ロール一覧
admin.get('/roles', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const allRoles = await c.env.DB.prepare(`
    SELECT ur.user_id, ur.role, u.name, u.username
    FROM user_roles ur JOIN users u ON ur.user_id = u.id
    WHERE u.school_id = ?
    ORDER BY u.name, ur.role
  `).bind(user.school_id || 1).all<any>()

  return c.json({ roles: allRoles.results })
})

// 管理設定テーブルの用意はプロセス内で1回だけ（毎回CREATE+INSERT 5件の往復を避ける）
const _adminSettingsEnsured = new Map<number, Promise<void>>()
function ensureAdminSettings(db: any, schoolId: number): Promise<void> {
  let p = _adminSettingsEnsured.get(schoolId)
  if (!p) {
    p = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS admin_settings (key TEXT, value TEXT NOT NULL DEFAULT '', school_id INTEGER DEFAULT 1, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`).run()
      const defaults: Record<string, string> = { teacher_can_users: 'false', teacher_can_posts: 'true', teacher_can_bulk: 'false', notif_self_default: 'true', allow_changes_until: '', pe_checklist_enabled: 'true' }
      for (const [k, v] of Object.entries(defaults)) {
        const existing = await db.prepare('SELECT key FROM admin_settings WHERE school_id = ? AND key = ?').bind(schoolId, k).first().catch(() => null)
        if (!existing) await db.prepare('INSERT INTO admin_settings (school_id, key, value) VALUES (?, ?, ?)').bind(schoolId, k, v).run()
      }
    })().catch((e: any) => { _adminSettingsEnsured.delete(schoolId); throw e })
    _adminSettingsEnsured.set(schoolId, p)
  }
  return p
}

// 管理設定取得
admin.get('/settings', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  await ensureAdminSettings(c.env.DB, user.school_id || 1)

  const result = await cached(`adminsettings:${user.school_id || 1}:`, 60_000, async () => {
    const settings = await c.env.DB.prepare('SELECT key, value FROM admin_settings WHERE school_id = ?').bind(user.school_id || 1).all<any>()
    const r: Record<string, string> = {}
    for (const s of settings.results || []) r[s.key] = s.value
    return r
  })
  return c.json({ settings: result })
})

// 管理設定更新
admin.put('/settings', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  const { settings } = await c.req.json()
  if (!settings || typeof settings !== 'object') return c.json({ error: '入力内容が正しくありません' }, 400)
  // 管理者は全項目、副管理者は用具確認のオン/オフだけ変更できる
  const keys = Object.keys(settings)
  const canUpdate = isAdmin(roles) || (roles.includes('sub_admin') && keys.length > 0 && keys.every((k) => k === 'pe_checklist_enabled'))
  if (!canUpdate) return c.json({ error: '権限がありません' }, 403)

  const allowedKeys = ['teacher_can_users', 'teacher_can_posts', 'teacher_can_bulk', 'notif_self_default', 'allow_changes_until', 'show_system_status', 'pe_checklist_enabled']
  for (const [key, value] of Object.entries(settings)) {
    if (!allowedKeys.includes(key) || String(value).length > 100) continue
    const existingSetting = await c.env.DB.prepare('SELECT key FROM admin_settings WHERE school_id = ? AND key = ?').bind(user.school_id || 1, key).first().catch(() => null)
    if (existingSetting) {
      await c.env.DB.prepare('UPDATE admin_settings SET value = ? WHERE school_id = ? AND key = ?').bind(String(value), user.school_id || 1, key).run()
    } else {
      await c.env.DB.prepare('INSERT INTO admin_settings (school_id, key, value) VALUES (?, ?, ?)').bind(user.school_id || 1, key, String(value)).run()
    }
  }
  cacheInvalidate(`adminsettings:${user.school_id || 1}:`); cacheInvalidate('health:'); cacheInvalidate(`feature:${user.school_id || 1}:`)
  await auditLog(c.env.DB, user.id, 'settings_update', '', Object.keys(settings).join(',').slice(0, 200))
  await notifyStaffImportant(c, user, `${user.name}先生が管理設定を変更しました`)
  return c.json({ success: true })
})

// プロフィール変更リクエスト一覧
admin.get('/profile-changes', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  await c.env.DB.prepare(`CREATE TABLE IF NOT EXISTS profile_change_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    school_id INTEGER DEFAULT 1,
    user_id INTEGER NOT NULL,
    field_name TEXT NOT NULL,
    old_value TEXT, new_value TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by INTEGER, reviewed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`).run()

  const pending = await c.env.DB.prepare(
    `SELECT p.*, u.name as user_name, u.grade, u.class_num, u.number
     FROM profile_change_requests p JOIN users u ON p.user_id = u.id
     WHERE p.school_id = ? AND p.status = 'pending' ORDER BY p.created_at DESC`
  ).bind(user.school_id || 1).all<any>()
  return c.json({ requests: pending.results })
})

// プロフィール変更リクエスト一括承認
admin.post('/profile-changes/bulk-approve', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const body = await c.req.json().catch(() => ({}))
  let query = "SELECT * FROM profile_change_requests WHERE school_id = ? AND status = 'pending'"
  const params: any[] = [user.school_id || 1]
  if (body.ids?.length) { query += ` AND id IN (${body.ids.map(() => '?').join(',')})`; params.push(...body.ids.map(Number)) }
  else if (body.user_id) { query += ' AND user_id = ?'; params.push(body.user_id) }

  const pending = await c.env.DB.prepare(query).bind(...params).all<any>()

  const APPROVABLE_FIELDS = ['name', 'grade', 'class_num', 'number', 'club', 'committee']
  for (const req of pending.results || []) {
    if (!APPROVABLE_FIELDS.includes(req.field_name)) continue
    if (req.field_name === 'name' &&
        await hasImpersonationName(c.env.DB, user.school_id || 1, req.user_id, req.new_value)) continue
    await c.env.DB.prepare(`UPDATE users SET ${req.field_name} = ? WHERE id = ? AND school_id = ?`).bind((req.new_value === 'null' ? '' : String(req.new_value)).slice(0, 100), req.user_id, user.school_id || 1).run()
    await c.env.DB.prepare(
      'UPDATE profile_change_requests SET status = ?, reviewed_by = ?, reviewed_at = datetime("now") WHERE id = ?'
    ).bind('approved', user.id, req.id).run()
    const fieldLabels: Record<string, string> = { name: '名前', grade: '学年', class_num: 'クラス', number: '番号', club: '部活動', committee: '委員会' }
    await c.env.DB.prepare(
      "INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'profile_approved', ?, '', ?)"
    ).bind(user.school_id || 1, req.user_id, `${fieldLabels[req.field_name] || req.field_name}の変更が承認されました`, user.id).run()
  }
  return c.json({ success: true, count: pending.results?.length || 0 })
})

// プロフィール変更リクエスト一括却下
admin.post('/profile-changes/bulk-reject', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)

  const body = await c.req.json().catch(() => ({}))
  let query = "UPDATE profile_change_requests SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now') WHERE school_id = ? AND status = 'pending'"
  const params: any[] = [user.id, user.school_id || 1]
  if (body.ids?.length) { query += ` AND id IN (${body.ids.map(() => '?').join(',')})`; params.push(...body.ids.map(Number)) }
  else if (body.user_id) { query += ' AND user_id = ?'; params.push(body.user_id) }

  const result = await c.env.DB.prepare(query).bind(...params).run()
  return c.json({ success: true, count: result.meta?.changes || 0 })
})

// プロフィール変更リクエスト承認
admin.post('/profile-changes/:id/approve', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  const id = parseInt(c.req.param('id'))

  const req = await c.env.DB.prepare("SELECT * FROM profile_change_requests WHERE id = ? AND school_id = ? AND status = 'pending'").bind(id, user.school_id || 1).first<any>()
  if (!req) return c.json({ error: '見つからないか、すでに処理済みです' }, 404)

  if (!['name', 'grade', 'class_num', 'number', 'club', 'committee'].includes(req.field_name)) {
    return c.json({ error: '変更できない項目です' }, 400)
  }
  if (req.field_name === 'name' &&
      await hasImpersonationName(c.env.DB, user.school_id || 1, req.user_id, req.new_value)) {
    return c.json({ error: 'その名前は使えません（先生・管理者や他のユーザーのログインIDと同じ名前にはできません）' }, 400)
  }
  await c.env.DB.prepare(`UPDATE users SET ${req.field_name} = ? WHERE id = ? AND school_id = ?`).bind((req.new_value === 'null' ? '' : String(req.new_value)).slice(0, 100), req.user_id, user.school_id || 1).run()
  await c.env.DB.prepare(
    'UPDATE profile_change_requests SET status = ?, reviewed_by = ?, reviewed_at = datetime("now") WHERE id = ?'
  ).bind('approved', user.id, id).run()

  const fieldLabels: Record<string, string> = { name: '名前', grade: '学年', class_num: 'クラス', number: '番号', club: '部活動', committee: '委員会' }
  await c.env.DB.prepare(
    "INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'profile_approved', ?, '', ?)"
  ).bind(user.school_id || 1, req.user_id, `${fieldLabels[req.field_name] || req.field_name}の変更が承認されました`, user.id).run()

  return c.json({ success: true })
})

// プロフィール変更リクエスト却下
admin.post('/profile-changes/:id/reject', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isStaff(roles)) return c.json({ error: '権限がありません' }, 403)
  const id = parseInt(c.req.param('id'))

  await c.env.DB.prepare(
    "UPDATE profile_change_requests SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ? AND school_id = ? AND status = 'pending'"
  ).bind(user.id, id, user.school_id || 1).run()

  return c.json({ success: true })
})


// ---- 運営者との直接メッセージ（管理者・副管理者のみ、自校分だけ）----
// 生徒・先生は読めない・送れない。他校のスレッドには一切触れない。
async function requireSchoolAdmin(c: any): Promise<any | null> {
  const user = await getUser(c)
  if (!user) return null
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!roles.includes('admin') && !roles.includes('sub_admin')) return null
  return { user, roles }
}

admin.get('/operator-messages/unread', async (c) => {
  const auth = await requireSchoolAdmin(c)
  if (!auth) return c.json({ error: '権限がありません' }, 403)
  const unread = await countUnreadForSchool(c.env.DB, auth.user.school_id ?? 1)
  return c.json({ unread })
})

admin.get('/operator-messages', async (c) => {
  const auth = await requireSchoolAdmin(c)
  if (!auth) return c.json({ error: '権限がありません' }, 403)
  const schoolId = auth.user.school_id ?? 1
  const messages = await listSchoolOperatorMessages(c.env.DB, schoolId)
  await markReadBySchool(c.env.DB, schoolId)
  return c.json({ messages })
})

admin.post('/operator-messages', async (c) => {
  const auth = await requireSchoolAdmin(c)
  if (!auth) return c.json({ error: '権限がありません' }, 403)
  if (!rateLimit(`opmsg:${auth.user.id}`, 20, 10 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const text = String(body?.body || '').trim()
  if (!text) return c.json({ error: 'メッセージを入力してください' }, 400)
  const lenErr = checkLen(text, 2000, 'メッセージ')
  if (lenErr) return c.json({ error: lenErr }, 400)
  const schoolId = auth.user.school_id ?? 1
  const senderName = auth.user.name || auth.user.username || '管理者'
  const id = await insertOperatorMessage(c.env.DB, schoolId, 'school', auth.user.id, senderName, text)
  await auditLog(c.env.DB, schoolId, auth.user.id, 'operator_message_send', '運営者へメッセージ送信').catch(() => {})
  const school = await c.env.DB.prepare('SELECT name FROM schools WHERE id = ?').bind(schoolId).first<any>().catch(() => null)
  notifyOperatorsOfMessage(c.env.DB, school?.name || '学校', senderName, text).catch(() => {})
  return c.json({ ok: true, id })
})

// ---- 意見箱（生徒・先生→運営管理者。見られるのは運営管理者と本人だけ）----
// 学校の管理者・副管理者は運営者メッセージを使うため、ここは使えない。
// 学校側は自分のスレッドしか読めず、他人の意見には一切触れない。
async function requireOpinionUser(c: any): Promise<any | null> {
  const user = await getUser(c)
  if (!user) return null
  const roles = await getUserRoles(c.env.DB, user.id)
  if (roles.includes('admin') || roles.includes('sub_admin')) return null
  return { user, roles }
}

admin.get('/opinion-box/unread', async (c) => {
  const auth = await requireOpinionUser(c)
  if (!auth) return c.json({ error: '権限がありません' }, 403)
  const unread = await countUnreadOpinionForUser(c.env.DB, auth.user.school_id ?? 1, auth.user.id)
  return c.json({ unread })
})

admin.get('/opinion-box', async (c) => {
  const auth = await requireOpinionUser(c)
  if (!auth) return c.json({ error: '権限がありません' }, 403)
  const schoolId = auth.user.school_id ?? 1
  const messages = await listOwnOpinionMessages(c.env.DB, schoolId, auth.user.id)
  await markOpinionReadByUser(c.env.DB, schoolId, auth.user.id)
  return c.json({ messages })
})

admin.post('/opinion-box', async (c) => {
  const auth = await requireOpinionUser(c)
  if (!auth) return c.json({ error: '権限がありません' }, 403)
  if (!rateLimit(`opinion:${auth.user.id}`, 20, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  const text = String(body?.body || '').trim()
  if (!text) return c.json({ error: '意見を入力してください' }, 400)
  const lenErr = checkLen(text, 2000, '意見')
  if (lenErr) return c.json({ error: lenErr }, 400)
  const schoolId = auth.user.school_id ?? 1
  const senderName = auth.user.name || auth.user.username || '利用者'
  const id = await insertOpinionMessage(c.env.DB, schoolId, auth.user.id, 'user', senderName, text)
  const school = await c.env.DB.prepare('SELECT name FROM schools WHERE id = ?').bind(schoolId).first<any>().catch(() => null)
  notifyOperatorsOfOpinion(c.env.DB, school?.name || '学校', senderName, text).catch(() => {})
  return c.json({ ok: true, id })
})

export default admin

// 操作ログの閲覧は学校側では廃止した（重要な操作は先生へ通知として流れる）。
// 記録自体は運営管理者の履歴・システム診断のために残す。
admin.get('/audit-logs', async (c) => {
  return c.json({ error: '操作ログは表示されません。重要な操作は先生への通知でお知らせします' }, 403)
})

// 全自動システム診断（毎日朝6時）の自校分だけを学校管理者・副管理者に見せる
admin.get('/diagnostics/latest', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!roles.some((r: string) => ['admin', 'sub_admin'].includes(r))) return c.json({ error: '権限がありません' }, 403)
  const latest = await getLatestDiagnostics(c.env.DB).catch(() => null)
  if (!latest?.report) return c.json({ latest: null })
  const mine = (latest.report.schools || []).find((s: any) => s.school_id === (user.school_id || 1)) || null
  return c.json({
    latest: {
      run_date: latest.run_date, trigger: latest.trigger, created_at: latest.created_at,
      global_checks: (latest.report.global_checks || []).filter((ch: any) => ch.name === 'データベース接続'), school: mine,
    },
  })
})

// ---- バックアップは運営管理者だけが行う ----
// 学校側（管理者・副管理者・先生・生徒）には操作させない。
// 自動バックアップ（朝6時）と運営画面の手動バックアップはそのまま残る。
const BACKUP_FORBIDDEN = { error: 'バックアップは運営管理者が行います。学校側では操作できません' }
admin.get('/backup/export', async (c) => c.json(BACKUP_FORBIDDEN, 403))
admin.get('/backup/list', async (c) => c.json(BACKUP_FORBIDDEN, 403))
admin.post('/backup/create', async (c) => c.json(BACKUP_FORBIDDEN, 403))
admin.get('/backup/stored/:id/download', async (c) => c.json(BACKUP_FORBIDDEN, 403))
admin.delete('/backup/stored/:id', async (c) => c.json(BACKUP_FORBIDDEN, 403))
admin.post('/backup/stored/:id/restore', async (c) => c.json(BACKUP_FORBIDDEN, 403))
admin.post('/backup/restore', async (c) => c.json(BACKUP_FORBIDDEN, 403))
