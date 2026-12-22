// 共通セキュリティ基盤: セッションIDハッシュ化・レート制限・監査ログ・入力検証
// セッションIDはCookieにのみ平文が入り、DBにはSHA-256ハッシュだけを保存する。
// DBが漏れてもセッションをそのまま乗っ取れないようにするため。

export { hashSessionId } from './security-hash'
import { invalidateAuthUser } from './cache'

// Renderのエッジ（Cloudflare）が付けるCF-Connecting-IPだけを実IPとして使う。
// X-Forwarded-Forはクライアントが偽装した値が先頭に残るため使わない。
// ローカル開発（Render外）でのみX-Real-IPを許す。
export function clientIp(c: any): string {
  for (const h of ['cf-connecting-ip', 'true-client-ip']) {
    const v = (c.req.header(h) || '').trim()
    if (/^[0-9a-fA-F:.]{3,45}$/.test(v)) return v
  }
  if (!process.env.RENDER) {
    const real = (c.req.header('x-real-ip') || '').trim()
    if (/^[0-9a-fA-F:.]{3,45}$/.test(real)) return real
  }
  return 'unknown'
}

// Web Push購読先は主要プッシュ事業者のホストだけ許可（SSRF防止）
export function isValidPushEndpoint(url: any): boolean {
  if (typeof url !== 'string' || url.length > 1000) return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:') return false
  const h = u.hostname.toLowerCase()
  return h === 'fcm.googleapis.com'
    || h === 'updates.push.services.mozilla.com'
    || h.endsWith('.push.apple.com')
    || h.endsWith('.notify.windows.com')
    || h.endsWith('.wns.windows.com')
}

// メモリ内スライディングウィンドウ方式のレート制限。
// 単一インスタンス前提（Render無料プランは1台）。再起動でリセットされる点は許容。
const buckets = new Map<string, number[]>()
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now()
  let arr = buckets.get(key)
  if (!arr) { arr = []; buckets.set(key, arr) }
  while (arr.length && arr[0] <= now - windowMs) arr.shift()
  if (arr.length >= limit) return false
  arr.push(now)
  if (buckets.size > 10000) {
    // メモリ肥大防止: 古いバケットを掃除
    for (const [k, v] of buckets) {
      if (!v.length || v[v.length - 1] <= now - windowMs) buckets.delete(k)
    }
  }
  return true
}

export const RATE_LIMIT_ERROR = '操作が多すぎます。少し待ってからもう一度お試しください'

// 文字数上限チェック。超過していればエラーメッセージ、OKならnull
export function checkLen(value: any, max: number, label: string): string | null {
  if (value === undefined || value === null) return null
  if (String(value).length > max) return `${label}は${max}文字以内にしてください`
  return null
}

// 添付ファイルURLは自サイトのアップロード経由のみ許可（外部URL・javascript:等の混入防止）
export function isValidFileUrl(url: any): boolean {
  if (url === undefined || url === null || url === '') return true
  return typeof url === 'string' && /^\/api\/upload\/uploads\/[0-9]+\/[A-Za-z0-9._-]+$/.test(url)
}

export const ALL_ROLES = ['admin', 'sub_admin', 'teacher', 'student', 'captain', 'vice_captain', 'chairman', 'vice_chairman', 'student_council']

// なりすまし防止: 表示名を、他人のログイン識別子（username/login_id）や
// 先生・管理者の表示名と完全に同じにはできない。
// ログインは名前でも解決されるため、識別子との衝突は他人のログインを吸う。
// 同姓同名の生徒同士（表示名だけの重複）は従来どおり許可する。
export async function hasImpersonationName(db: any, schoolId: number, selfId: number, name: any): Promise<boolean> {
  const n = String(name ?? '').trim()
  if (!n) return false
  try {
    const hit = await db.prepare(
      `SELECT u.id FROM users u WHERE u.school_id = ? AND u.id != ?
         AND (u.username = ? OR u.login_id = ?
           OR (u.name = ? AND (u.role IN ('admin', 'sub_admin', 'teacher')
             OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id
                        AND ur.role IN ('admin', 'sub_admin', 'teacher')))))
       LIMIT 1`
    ).bind(schoolId, selfId, n, n, n).first<any>()
    return !!hit
  } catch { return false }
}

// 全セッション失効（パスワード変更・停止・削除・権限剥奪時）
export async function revokeSessions(db: any, userId: number, exceptSessionHash?: string): Promise<void> {
  invalidateAuthUser(userId)
  try {
    if (exceptSessionHash) {
      await db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(userId, exceptSessionHash).run()
    } else {
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run()
    }
  } catch {}
}

// 監査ログ（管理操作の記録）。失敗しても本処理は止めない。
let _auditReady: Promise<void> | null = null
export async function auditLog(db: any, actorId: number | null, action: string, target?: string, detail?: string,
  names?: { actorName?: string | null; targetName?: string | null; schoolId?: number | null }): Promise<void> {
  if (!db) return
  try {
    if (!_auditReady) {
      _auditReady = (async () => {
        await db.prepare(`CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_id INTEGER,
          actor_name TEXT,
          action TEXT NOT NULL,
          target TEXT,
          target_name TEXT,
          detail TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`).run()
        // 既存テーブルへの列追加（あれば失敗を無視）
        await db.prepare('ALTER TABLE audit_logs ADD COLUMN actor_name TEXT').run().catch(() => {})
        await db.prepare('ALTER TABLE audit_logs ADD COLUMN target_name TEXT').run().catch(() => {})
        await db.prepare('ALTER TABLE audit_logs ADD COLUMN school_id INTEGER DEFAULT 1').run().catch(() => {})
      })().catch((e: any) => { _auditReady = null; throw e })
    }
    await _auditReady
    // 実行者名・対象者名を保存（後でユーザーが削除・改名されても誰か分かるように）
    let actorName = names?.actorName ?? null
    if (!actorName && actorId) {
      const a = await db.prepare('SELECT name FROM users WHERE id = ?').bind(actorId).first().catch(() => null)
      actorName = a?.name ?? null
    }
    let targetName = names?.targetName ?? null
    const m = target ? String(target).match(/^user:(\d+)$/) : null
    if (!targetName && m) {
      const t = await db.prepare('SELECT name FROM users WHERE id = ?').bind(parseInt(m[1])).first().catch(() => null)
      targetName = t?.name ?? null
    }
    // 学校IDは呼び出し側指定を優先し、無ければ実行者の所属校を引く（他校のログに混ぜない）
    let schoolId = names?.schoolId ?? null
    if (!schoolId && actorId) {
      const a = await db.prepare('SELECT school_id FROM users WHERE id = ?').bind(actorId).first().catch(() => null)
      schoolId = a?.school_id ?? null
    }
    // 学校が特定できないログを学校1に混ぜない（NULLのまま記録し、どの学校の画面にも出さない）
    await db.prepare('INSERT INTO audit_logs (school_id, actor_id, actor_name, action, target, target_name, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(schoolId, actorId, actorName ? String(actorName).slice(0, 100) : null, action,
        target ? String(target).slice(0, 200) : null,
        targetName ? String(targetName).slice(0, 100) : null,
        detail ? String(detail).slice(0, 1000) : null).run()
  } catch {}
}

// ---- ログイン総当たり対策 ----
// 失敗回数をキー単位（学校+ID / IP / IP+学校+ID / 運営ID等）で数え、
// 一定回数でロック。ロックを繰り返すほど待ち時間を倍々に延ばす（上限あり）。
// 単一インスタンス前提のメモリ内管理（再起動でリセットされる点は許容）。
type LoginGuardEntry = { fails: number; lockLevel: number; lockedUntil: number; lastFail: number }
const loginGuard = new Map<string, LoginGuardEntry>()
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000
const LOGIN_LOCK_LEVEL_DECAY_MS = 24 * 60 * 60 * 1000

export type LoginGuardRule = { key: string; threshold: number; baseLockMinutes: number; maxLockMinutes: number }

// ロック中なら残り分数（切り上げ）、そうでなければ0
export function loginLockRemainingMinutes(rules: LoginGuardRule[]): number {
  const now = Date.now()
  let remaining = 0
  for (const r of rules) {
    const e = loginGuard.get(r.key)
    if (e && e.lockedUntil > now) remaining = Math.max(remaining, Math.ceil((e.lockedUntil - now) / 60000))
  }
  return remaining
}

// ---- セキュリティ兆候の集計（システム診断用） ----
// ログイン失敗等をDBに1件ずつ書くと攻撃時に書き込み枠を消費するため、
// メモリ内で直近48時間分だけ数える（再起動で消える分は監査ログのロック記録で補う）。
type SecurityEvent = { type: string; schoolCode: string; at: number }
const securityEvents: SecurityEvent[] = []
export function recordSecurityEvent(type: string, schoolCode = ''): void {
  const now = Date.now()
  securityEvents.push({ type, schoolCode: String(schoolCode || '').slice(0, 40), at: now })
  if (securityEvents.length > 20000) {
    const cutoff = now - 48 * 60 * 60 * 1000
    let drop = 0
    while (drop < securityEvents.length && securityEvents[drop].at < cutoff) drop++
    securityEvents.splice(0, Math.max(drop, securityEvents.length - 20000))
  }
}
// 直近hours時間の兆候を学校コード別・種類別に数える
export function getSecurityEventStats(hours = 24): Record<string, Record<string, number>> {
  const cutoff = Date.now() - hours * 60 * 60 * 1000
  const out: Record<string, Record<string, number>> = {}
  for (const e of securityEvents) {
    if (e.at < cutoff) continue
    const key = e.schoolCode || '(不明)'
    out[key] = out[key] || {}
    out[key][e.type] = (out[key][e.type] || 0) + 1
  }
  return out
}

// 失敗を記録し、新たにロックがかかったルールのキーを返す
export function recordLoginFailure(rules: LoginGuardRule[]): string[] {
  // 診断用に失敗を1回だけ数える（acct:学校コード:ID / ops-acct:ID が対象）
  for (const r of rules) {
    const m = r.key.match(/^acct:([^:]+):/)
    if (m) { recordSecurityEvent('login_failure', m[1]); break }
    if (r.key.startsWith('ops-acct:')) { recordSecurityEvent('ops_login_failure', 'ops'); break }
  }
  const now = Date.now()
  const newlyLocked: string[] = []
  for (const r of rules) {
    let e = loginGuard.get(r.key)
    if (!e) { e = { fails: 0, lockLevel: 0, lockedUntil: 0, lastFail: 0 }; loginGuard.set(r.key, e) }
    if (e.lastFail && now - e.lastFail > LOGIN_LOCK_LEVEL_DECAY_MS) e.lockLevel = 0
    if (e.lastFail && now - e.lastFail > LOGIN_FAIL_WINDOW_MS && e.lockedUntil <= now) e.fails = 0
    e.fails++
    e.lastFail = now
    if (e.fails >= r.threshold && e.lockedUntil <= now) {
      const minutes = Math.min(r.maxLockMinutes, r.baseLockMinutes * Math.pow(2, e.lockLevel))
      e.lockedUntil = now + minutes * 60 * 1000
      e.lockLevel++
      e.fails = 0
      newlyLocked.push(r.key)
      const lm = r.key.match(/^acct:([^:]+):/)
      if (lm) recordSecurityEvent('login_lock', lm[1])
      else if (r.key.startsWith('ops-acct:')) recordSecurityEvent('ops_login_lock', 'ops')
    }
  }
  if (loginGuard.size > 20000) {
    for (const [k, v] of loginGuard) {
      if (v.lockedUntil <= now && now - v.lastFail > LOGIN_LOCK_LEVEL_DECAY_MS) loginGuard.delete(k)
    }
  }
  return newlyLocked
}

// ログイン成功時: そのアカウントの失敗記録を消す（IP側は失敗回数だけリセットし、
// ロック段階は残して総当たりの再開を抑える。学校の共有IPで正規ログインが
// 巻き添えにならないようIPの失敗回数は消す）
export function recordLoginSuccess(accountKeys: string[], ipKeys: string[] = []): void {
  for (const k of accountKeys) loginGuard.delete(k)
  for (const k of ipKeys) {
    const e = loginGuard.get(k)
    if (e) e.fails = 0
  }
}

// 添付ファイルURLが自校のファイルか検証する（他校ファイルURLの貼り付け防止）。
// files行が無い旧ファイルは、キー内のアップロード者IDの所属校で判定する。
export async function isOwnSchoolFileUrl(db: any, url: any, schoolId: number): Promise<boolean> {
  if (!url) return true
  const m = String(url).match(/^\/api\/upload\/(uploads\/([0-9]+)\/[A-Za-z0-9._-]+)$/)
  if (!m) return false
  try {
    const row = await db.prepare('SELECT school_id FROM files WHERE r2_key = ?').bind(m[1]).first()
    if (row) return (row.school_id || 1) === schoolId
    const owner = await db.prepare('SELECT school_id FROM users WHERE id = ?').bind(parseInt(m[2])).first()
    return !!owner && (owner.school_id || 1) === schoolId
  } catch { return false }
}

// 先生・管理者がパスワードを再設定したら、そのアカウントのログインロックを解除する
// （ロックされた本人が先生に頼んで直してもらう運用を塞がないため）
export function clearLoginGuardByIdentifier(identifiers: (string | null | undefined)[]): void {
  const ids = identifiers.filter(Boolean).map(String)
  if (!ids.length) return
  for (const k of [...loginGuard.keys()]) {
    if (ids.some((id) => k.endsWith(':' + id))) loginGuard.delete(k)
  }
}
