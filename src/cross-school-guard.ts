// 他校アクセスの即時遮断。
//
// 学校分離の本体は各APIの school_id 絞り込みだが、それだけだと
// 「他校のIDを指定した」試行が通常の404と区別できず、攻撃に気づけない。
// ここでは「実在する他校データへのアクセス試行」だけを明確に検知して、
//  1. そのリクエストを即403で拒否する
//  2. 遮断履歴（cross_school_blocks）・学校の操作ログ・運営ログに記録する
//  3. 短時間に繰り返したらセッション失効、さらに繰り返したらアカウント一時ロック
// まで行う。存在しないID・自校データへの通常アクセスは対象にしない（誤爆防止）。
//
// 検知箇所:
//  - URL改変: ログイン済みで他校URL（Refererの /s/学校コード）からAPIを叩く
//  - パスのID指定: /api/posts/:id 等、既知リソースのIDが他校の行を指す
//  - 本文のID指定: メンバー・質問先・相談先・通知先などに他校ユーザーID
//  - ファイル: 他校ファイルのキー指定（upload.ts側で検知してここへ記録）
import { getCookie } from 'hono/cookie'
import { getAuthUser, cacheInvalidate } from './cache'
import { auditLog, clientIp, recordSecurityEvent, revokeSessions } from './security'
import { setAccountSecurityLock } from './security-hash'

export const CROSS_SCHOOL_ERROR = '他校のデータにはアクセスできません'

// エスカレーション条件（10分間ウィンドウ）
const WINDOW_MS = 10 * 60 * 1000
const REVOKE_AT = 3 // 3回で全セッション失効
const LOCK_AT = 5 // 5回でアカウント30分ロック
const LOCK_MINUTES = 30
// 同じ対象への連続アクセス（画面のポーリング等）は1回として数える
const DEDUPE_MS = 60 * 1000
// 攻撃で書き込み枠を焼かないよう、DB記録は1ユーザー1時間20件まで
const MAX_DB_WRITES_PER_HOUR = 20

type AttemptState = {
  times: number[]
  lastByKey: Map<string, number>
  dbWrites: number[]
}
const attempts = new Map<number, AttemptState>()

let _tableReady: Promise<void> | null = null
export function ensureCrossSchoolTable(db: any): Promise<void> {
  if (!db) return Promise.resolve()
  if (!_tableReady) {
    _tableReady = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS cross_school_blocks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER,
        actor_id INTEGER,
        actor_name TEXT,
        target_school_id INTEGER,
        kind TEXT NOT NULL,
        detail TEXT,
        ip TEXT,
        action_taken TEXT NOT NULL DEFAULT 'blocked',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`).run()
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_cross_blocks_created ON cross_school_blocks(created_at DESC, id DESC)').run().catch(() => {})
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_cross_blocks_school ON cross_school_blocks(school_id, created_at DESC)').run().catch(() => {})
    })().catch((e: any) => { _tableReady = null; throw e })
  }
  return _tableReady
}

async function notifySchoolAdmins(db: any, actor: any, count: number, action: string): Promise<void> {
  try {
    const admins = await db.prepare(
      `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.school_id = ? AND ur.role IN ('admin', 'sub_admin') AND u.id != ?`
    ).bind(actor.school_id || 1, actor.id).all<any>()
    const body = `${actor.name || 'ユーザー'}さんが他校のデータへのアクセスを${count}回試みたため遮断しました。` +
      (action === 'locked'
        ? `アカウントを${LOCK_MINUTES}分間ロックしています。`
        : '全セッションを失効させました。')
    await Promise.all((admins.results || []).map((r: any) =>
      db.prepare("INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'system_notice', ?, ?, NULL)")
        .bind(actor.school_id || 1, r.id, 'システム連絡：他校アクセスを遮断しました', body).run().catch(() => {})
    ))
    if (admins.results?.length) { cacheInvalidate('notif:'); cacheInvalidate('notifcount:') }
  } catch {}
}

// 他校アクセス試行を記録し、繰り返しに応じて失効・ロックする。
// 戻り値: 直近10分の試行回数と取った措置。
export async function recordCrossSchoolAttempt(
  c: any, actor: any,
  opts: { kind: string; targetSchoolId?: number | null; detail: string; dedupeKey?: string }
): Promise<{ count: number; action: 'blocked' | 'revoked' | 'locked' }> {
  const db = c.env.DB
  const now = Date.now()
  let st = attempts.get(actor.id)
  if (!st) { st = { times: [], lastByKey: new Map(), dbWrites: [] }; attempts.set(actor.id, st) }
  st.times = st.times.filter((t) => now - t < WINDOW_MS)
  const dedupeKey = opts.dedupeKey || `${opts.kind}:${opts.targetSchoolId || ''}:${opts.detail}`
  const last = st.lastByKey.get(dedupeKey) || 0
  if (now - last < DEDUPE_MS) {
    // 同じ対象への連続アクセスは数え直さない（1回の画面表示で失効させない）
    return { count: st.times.length, action: 'blocked' }
  }
  st.lastByKey.set(dedupeKey, now)
  st.times.push(now)
  const count = st.times.length

  let action: 'blocked' | 'revoked' | 'locked' = 'blocked'
  if (count >= LOCK_AT) action = 'locked'
  else if (count === REVOKE_AT) action = 'revoked'

  // 名前が未設定（初回設定前）でも誰か分かるよう、ログインIDまで含めて記録する
  const actorLabel = String(actor.name || '').trim() || actor.username || actor.login_id || `ID:${actor.id}`
  recordSecurityEvent('cross_school_blocked', actor.school_code || 'jochu')
  console.error(`[cross-school] blocked user=${actor.id} school=${actor.school_id} kind=${opts.kind} target_school=${opts.targetSchoolId} count10m=${count} action=${action} detail=${opts.detail}`)

  // DB記録（書き込み枠保護のため上限付き。超えた分もメモリ集計と措置は続く）
  st.dbWrites = st.dbWrites.filter((t) => now - t < 60 * 60 * 1000)
  if (db && st.dbWrites.length < MAX_DB_WRITES_PER_HOUR) {
    st.dbWrites.push(now)
    try {
      await ensureCrossSchoolTable(db)
      await db.prepare(
        `INSERT INTO cross_school_blocks (school_id, actor_id, actor_name, target_school_id, kind, detail, ip, action_taken)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(actor.school_id || 1, actor.id, String(actorLabel).slice(0, 100),
        opts.targetSchoolId ?? null, opts.kind, String(opts.detail).slice(0, 300),
        clientIp(c), action).run()
    } catch {}
    await auditLog(db, actor.id, 'cross_school_blocked', opts.kind,
      `${actorLabel}さんの他校アクセスを遮断しました（${opts.detail}、直近10分${count}回、措置:${action}）`,
      { actorName: actorLabel, schoolId: actor.school_id || 1 }).catch(() => {})
    try {
      await db.prepare(`CREATE TABLE IF NOT EXISTS ops_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operator_id INTEGER, operator_name TEXT, action TEXT NOT NULL, detail TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`).run()
      const schoolName = actor.school_name || actor.school_code || ''
      await db.prepare('INSERT INTO ops_audit_logs (operator_id, operator_name, action, detail) VALUES (NULL, ?, ?, ?)')
        .bind('セキュリティ', 'cross_school_blocked',
          `${schoolName}：${actorLabel}さんの他校アクセスを遮断（${opts.detail}、直近10分${count}回、措置:${action}）`).run()
    } catch {}
  }

  if (action === 'revoked' || action === 'locked') {
    if (action === 'locked') setAccountSecurityLock(actor.id, LOCK_MINUTES)
    if (db) await revokeSessions(db, actor.id).catch(() => {})
    if (db && (count === REVOKE_AT || count === LOCK_AT)) {
      await notifySchoolAdmins(db, actor, count, action).catch(() => {})
    }
  }
  return { count, action }
}

// 本文で指定されたユーザーID群に他校ユーザーが混ざっていないか確認する。
// 混ざっていたら記録して true（呼び出し側は403を返す）。
export async function hasCrossSchoolUserIds(
  c: any, actor: any, ids: any[], kind: string
): Promise<boolean> {
  const clean = [...new Set((ids || []).map((i) => parseInt(i)).filter((i) => Number.isInteger(i) && i > 0))].slice(0, 100)
  if (!clean.length || !c.env.DB) return false
  const rows = await c.env.DB.prepare(
    `SELECT id, school_id FROM users WHERE id IN (${clean.map(() => '?').join(',')}) AND school_id != ? LIMIT 1`
  ).bind(...clean, actor.school_id || 1).all<any>().catch(() => ({ results: [] }))
  const hit = rows.results?.[0]
  if (!hit) return false
  await recordCrossSchoolAttempt(c, actor, {
    kind, targetSchoolId: hit.school_id,
    detail: `${kind}で他校ユーザーID ${hit.id} を指定`,
    dedupeKey: `${kind}:user:${hit.id}`,
  })
  return true
}

// パスのIDが指すリソースとテーブル・表示名の対応。
// ここに無い経路は各ルートの school_id 絞り込みで従来どおり遮断される。
const ID_PATTERNS: { re: RegExp; table: string; kind: string; label: string }[] = [
  { re: /^\/api\/posts\/(\d+)(?:\/|$)/, table: 'posts', kind: 'post', label: '投稿' },
  { re: /^\/api\/messages\/threads\/(\d+)(?:\/|$)/, table: 'message_threads', kind: 'thread', label: 'メッセージスレッド' },
  { re: /^\/api\/questions\/consultations\/(\d+)(?:\/|$)/, table: 'consultations', kind: 'consultation', label: '相談' },
  { re: /^\/api\/questions\/(\d+)(?:\/|$)/, table: 'questions', kind: 'question', label: '質問' },
  { re: /^\/api\/surveys\/(\d+)(?:\/|$)/, table: 'surveys', kind: 'survey', label: 'アンケート' },
  { re: /^\/api\/checklist\/items\/(\d+)(?:\/|$)/, table: 'pe_checklist_items', kind: 'checklist_item', label: '備品' },
  { re: /^\/api\/checklist\/rentals\/(\d+)(?:\/|$)/, table: 'pe_rentals', kind: 'rental', label: '貸出し' },
  { re: /^\/api\/admin\/users\/(\d+)(?:\/|$)/, table: 'users', kind: 'user', label: 'ユーザー' },
  { re: /^\/api\/admin\/profile-changes\/(\d+)(?:\/|$)/, table: 'profile_change_requests', kind: 'profile_change', label: 'プロフィール変更申請' },
  { re: /^\/api\/admin\/backup\/stored\/(\d+)(?:\/|$)/, table: 'school_backups', kind: 'backup', label: 'バックアップ' },
  { re: /^\/api\/auth\/notifications\/(\d+)(?:\/|$)/, table: 'notifications', kind: 'notification', label: '通知' },
  { re: /^\/api\/admin\/notifications\/self\/(\d+)(?:\/|$)/, table: 'notifications', kind: 'notification', label: '通知' },
]

// 全API共通の遮断ミドルウェア。
// 学校判定はURLではなくセッション側のschool_idを正とする。
export async function crossSchoolGuard(c: any, next: any) {
  const path = new URL(c.req.url).pathname
  const exempt = path.startsWith('/api/ops') || path.startsWith('/api/schools/') ||
    path === '/api/auth/login' || path === '/api/auth/register' || path === '/api/auth/init' ||
    path === '/api/notifications/vapid-key'
  if (exempt || !c.env.DB || !getCookie(c, 'session')) return next()

  const actor = await getAuthUser(c).catch(() => null)
  if (!actor) return next() // 未ログイン・ロック中は各ルートの認証で弾かれる

  // 1. 他校URL（Referer）からのAPIアクセス
  const referer = c.req.header('referer') || ''
  let urlCode = ''
  try {
    const m = new URL(referer).pathname.match(/^\/s\/([a-z0-9-]+)/i)
    if (m) urlCode = m[1].toLowerCase()
  } catch {}
  if (urlCode && (actor.school_code || 'jochu') !== urlCode) {
    const target = await c.env.DB.prepare('SELECT id FROM schools WHERE code = ?')
      .bind(urlCode).first<any>().catch(() => null)
    await recordCrossSchoolAttempt(c, actor, {
      kind: 'url', targetSchoolId: target?.id ?? null,
      detail: `他校URL /s/${urlCode} からAPIアクセス`,
      dedupeKey: `url:${urlCode}`,
    })
    return c.json({ error: '所属する学校とURLが違います。自分の学校のURLから開いてください', code: 'cross_school_blocked' }, 403)
  }

  // 2. パスのIDが他校の行を指している
  for (const p of ID_PATTERNS) {
    const m = path.match(p.re)
    if (!m) continue
    const id = parseInt(m[1])
    const row = await c.env.DB.prepare(`SELECT school_id FROM ${p.table} WHERE id = ?`)
      .bind(id).first<any>().catch(() => null)
    if (row && (row.school_id || 1) !== (actor.school_id || 1)) {
      await recordCrossSchoolAttempt(c, actor, {
        kind: p.kind, targetSchoolId: row.school_id,
        detail: `他校の${p.label}ID ${id} へアクセス`,
        dedupeKey: `${p.kind}:${id}`,
      })
      return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
    }
    break
  }
  return next()
}

// 運営画面用の遮断履歴
export async function listCrossSchoolBlocks(db: any, limit = 100): Promise<any[]> {
  if (!db) return []
  await ensureCrossSchoolTable(db).catch(() => {})
  const rows = await db.prepare(
    `SELECT b.id, b.school_id, b.actor_id,
            COALESCE(NULLIF(b.actor_name, ''), NULLIF(u.name, ''), u.username, u.login_id) as actor_name,
            u.username as actor_username, u.login_id as actor_login_id,
            u.grade as actor_grade, u.class_num as actor_class_num, u.role as actor_role,
            b.target_school_id,
            b.kind, b.detail, b.ip, b.action_taken, b.created_at,
            s.name as school_name, s.code as school_code,
            ts.name as target_school_name, ts.code as target_school_code
     FROM cross_school_blocks b
     LEFT JOIN users u ON u.id = b.actor_id
     LEFT JOIN schools s ON s.id = b.school_id
     LEFT JOIN schools ts ON ts.id = b.target_school_id
     ORDER BY b.id DESC LIMIT ?`
  ).bind(Math.min(300, Math.max(1, limit))).all<any>().catch(() => ({ results: [] }))
  return rows.results || []
}

export async function countCrossSchoolBlocks24h(db: any): Promise<number> {
  if (!db) return 0
  const row = await db.prepare(
    "SELECT COUNT(*) as cnt FROM cross_school_blocks WHERE created_at >= datetime('now', '-1 day')"
  ).first<any>().catch(() => null)
  return row?.cnt || 0
}
