// OWASP推奨（PBKDF2-HMAC-SHA256）600,000回。実測約150msでログイン体感に影響なし
const ITERATIONS = 600_000
const LEGACY_SALT = 'jochu_salt_2024'

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0))
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    key,
    256,
  )
  return `pbkdf2$${ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(bits))}`
}

export function isLegacyPasswordHash(hash: string): boolean {
  return !hash.startsWith('pbkdf2$')
}

// 旧方式・旧反復回数のハッシュは、ログイン成功時に現行方式へ作り直す
export function needsRehash(hash: string): boolean {
  if (isLegacyPasswordHash(hash)) return true
  const iterations = Number(hash.split('$')[1])
  return !Number.isInteger(iterations) || iterations < ITERATIONS
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false

  if (isLegacyPasswordHash(stored)) {
    try {
      const data = new TextEncoder().encode(password + LEGACY_SALT)
      const hash = await crypto.subtle.digest('SHA-256', data)
      return timingSafeEqual(new Uint8Array(hash), fromBase64(stored))
    } catch { return false }
  }

  const [, iterationsText, saltText, hashText] = stored.split('$')
  const iterations = Number(iterationsText)
  if (!Number.isInteger(iterations) || iterations < 10_000 || !saltText || !hashText) return false

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(saltText), iterations },
    key,
    256,
  )
  return timingSafeEqual(new Uint8Array(bits), fromBase64(hashText))
}

// よく使われる弱いパスワード・推測されやすい並びを弾く
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwerty123', 'qwertyuiop', '11111111', '00000000', '87654321', 'abcd1234',
  'letmein123', 'admin123', 'administrator', 'iloveyou', 'football', 'baseball',
  'sunshine', 'princess', 'dragon123', 'monkey123', 'shadow123', 'master123',
  'school123', 'student1', 'teacher1', 'kokuban1', 'jochu123', 'sakura123',
  'password2024', 'password2025', 'password2026', '12341234', '1q2w3e4r',
  'zxcvbnm1', 'asdfghjk', 'qazwsxedc', 'pokemon1', 'naruto123', 'minecraft',
])
export function weakPasswordReason(password: string): string | null {
  const pw = String(password || '')
  const lower = pw.toLowerCase()
  if (COMMON_PASSWORDS.has(lower)) return 'よく使われるパスワードは使えません。別のものにしてください'
  if (/^(.)\1+$/.test(pw)) return '同じ文字だけのパスワードは使えません'
  if (/^(0123456789|1234567890|9876543210|abcdefghij|qwertyuiop)/.test(lower)) {
    return '並んだ文字だけのパスワードは使えません'
  }
  return null
}
