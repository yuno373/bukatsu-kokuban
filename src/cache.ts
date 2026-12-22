// サーバー側メモリキャッシュ（D1無料枠の読み取り行数削減用）
// Render無料プランは1インスタンス前提。短時間TTL＋変更時無効化で使う。
import { getCookie } from 'hono/cookie'
import { hashSessionId, accountSecurityLockRemaining } from './security-hash'

type Entry = { value: any; expires: number }
const store = new Map<string, Entry>()
const inflight = new Map<string, Promise<any>>()

export function cacheGet(key: string): any | undefined {
  const e = store.get(key)
  if (!e) return undefined
  if (e.expires <= Date.now()) { store.delete(key); return undefined }
  return e.value
}

export function cacheSet(key: string, value: any, ttlMs: number): void {
  if (store.size > 5000) {
    const now = Date.now()
    for (const [k, v] of store) if (v.expires <= now) store.delete(k)
    if (store.size > 5000) store.clear()
  }
  store.set(key, { value, expires: Date.now() + ttlMs })
}

export function cacheInvalidate(prefix: string): void {
  for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k)
  // 取得中のローダーも無効化する。完了時に古い値が再キャッシュされないようにする
  for (const k of inflight.keys()) if (k.startsWith(prefix)) inflight.delete(k)
}

// 同時リクエストの重複クエリを1回にまとめる（朝の一斉アクセス対策）
export async function cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const hit = cacheGet(key)
  if (hit !== undefined) return hit
  let p = inflight.get(key)
  if (!p) {
    p = loader().then((v) => { if (inflight.get(key) === p) { cacheSet(key, v, ttlMs); inflight.delete(key) } return v })
      .catch((e) => { inflight.delete(key); throw e })
    inflight.set(key, p)
  }
  return p
}

// ---- 認証キャッシュ ----
// セッションハッシュ→ユーザー＋ロールを最大60秒保持。
// 停止・パスワード変更・ロール変更時は invalidateAuthUser で即無効化する。
const AUTH_TTL_MS = 60_000
const authByUser = new Map<number, Set<string>>()

export function invalidateAuthUser(userId: number): void {
  const keys = authByUser.get(userId)
  if (keys) { for (const k of keys) store.delete(k); authByUser.delete(userId) }
  for (const k of [`roles:${userId}`, `notif:${userId}`, `notifcount:${userId}`, `unread:${userId}`]) {
    store.delete(k); inflight.delete(k)
  }
}

export async function getAuthUser(c: any): Promise<any | null> {
  const sessionId = getCookie(c, 'session')
  if (!sessionId || !c.env.DB) return null
  const hash = await hashSessionId(sessionId)
  const key = `auth:${hash}`
  const hit = cacheGet(key)
  // 他校アクセス試行の繰り返しで一時ロック中は、キャッシュがあっても認証しない
  if (hit !== undefined) return hit && accountSecurityLockRemaining(hit.id) > 0 ? null : hit
  // 同時ポーリングで同一セッションのクエリが重複しないよう合流する
  const flying = inflight.get(key)
  if (flying) { const u = await flying; return u && accountSecurityLockRemaining(u.id) > 0 ? null : u }
  const load = (async () => {
  // 学校分離はfail-closed: schoolsとJOINできない・停止中・school_id欠落の
  // ユーザーは認証しない（学校1へ寄せるフォールバックは他校混入になるため廃止）
  const user = await c.env.DB.prepare(
    `SELECT u.id, u.school_id, u.username, u.login_id, u.role, u.name, u.grade, u.class_num, u.number, u.club, u.committee, u.subject, u.is_homeroom, u.homeroom_class, u.homeroom_year, u.avatar_url, u.bio, u.first_login, u.is_active, u.must_change_password,
            sc.code as school_code, sc.name as school_name, sc.clubs_json as school_clubs_json, sc.committees_json as school_committees_json
     FROM sessions s JOIN users u ON u.id = s.user_id
     JOIN schools sc ON sc.id = u.school_id AND sc.status = 'active'
     WHERE s.id = ? AND s.expires_at > datetime("now") AND (u.is_active IS NULL OR u.is_active != 0)`
  ).bind(hash).first<any>().catch((e: any) => {
    if (e?.code === 'd1_limit') throw e
    console.error('[auth] session lookup failed (fail-closed)', e)
    return null
  })
  if (user) {
    cacheSet(key, user, AUTH_TTL_MS)
    let set = authByUser.get(user.id)
    if (!set) { set = new Set(); authByUser.set(user.id, set) }
    set.add(key)
  } else {
    // 無効セッションの連打でD1を叩き続けないよう短時間だけ負キャッシュ
    cacheSet(key, null, 5_000)
  }
  return user || null
  })()
  inflight.set(key, load)
  try {
    const user = await load
    return user && accountSecurityLockRemaining(user.id) > 0 ? null : user
  } finally {
    if (inflight.get(key) === load) inflight.delete(key)
  }
}

export async function getRolesCached(db: any, userId: number): Promise<string[]> {
  return cached(`roles:${userId}`, AUTH_TTL_MS, async () => {
    try {
      const roles = await db.prepare('SELECT role FROM user_roles WHERE user_id = ?').bind(userId).all<any>()
      return (roles?.results || []).map((r: any) => r.role).filter(Boolean)
    } catch (e: any) {
      if (e?.code === 'd1_limit') throw e
      return []
    }
  })
}
