export async function hashSessionId(sessionId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sessionId))
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// アカウント一時ロック（他校アクセス試行の繰り返し等）。
// ログイン総当たり対策と同じくメモリ内管理（単一インスタンス前提、再起動で解除）。
// cache.ts / security.ts の循環importを避けるため、依存の無いこのファイルに置く。
const accountLocks = new Map<number, number>()

export function setAccountSecurityLock(userId: number, minutes: number): void {
  accountLocks.set(userId, Date.now() + minutes * 60 * 1000)
}

// ロック中なら残り分数（切り上げ）、そうでなければ0
export function accountSecurityLockRemaining(userId: number): number {
  const until = accountLocks.get(userId) || 0
  if (until <= Date.now()) {
    if (until) accountLocks.delete(userId)
    return 0
  }
  return Math.ceil((until - Date.now()) / 60000)
}

export function clearAccountSecurityLock(userId: number): void {
  accountLocks.delete(userId)
}
