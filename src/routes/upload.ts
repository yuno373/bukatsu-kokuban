import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, auditLog } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate } from '../cache'
import { recordCrossSchoolAttempt, CROSS_SCHOOL_ERROR } from '../cross-school-guard'

type Bindings = { DB: any; R2: any }

const upload = new Hono<{ Bindings: Bindings }>()

async function getUser(c: any) { return getAuthUser(c) }

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }

// 先頭バイト（マジックバイト）で実際の形式を判定。申告MIMEだけでは偽装できるため。
function detectType(buf: Uint8Array): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif'
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp'
  if (buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d) return 'application/pdf'
  return null
}

// ファイルアップロード（R2）
upload.post('/', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!rateLimit(`upload:${user.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)

  const formData = await c.req.formData().catch(() => null)
  const file = formData?.get('file') as File | null
  if (!file || typeof file === 'string') return c.json({ error: 'ファイルが必要です' }, 400)

  const maxSize = 10 * 1024 * 1024
  if (file.size > maxSize) {
    return c.json({ error: 'ファイルサイズは10MB以下にしてください' }, 400)
  }
  if (file.size === 0) return c.json({ error: '空のファイルはアップロードできません' }, 400)

  const arrayBuffer = await file.arrayBuffer()
  const detected = detectType(new Uint8Array(arrayBuffer.slice(0, 16)))
  if (!detected) {
    return c.json({ error: '許可されていないファイル形式です（画像またはPDFのみ）' }, 400)
  }

  const extMap: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf' }
  const ext = extMap[detected]
  const r2Key = `uploads/${user.id}/${Date.now()}-${crypto.randomUUID().replace(/-/g, '')}.${ext}`

  await c.env.R2.put(r2Key, arrayBuffer, {
    httpMetadata: { contentType: detected },
    customMetadata: { originalName: String(file.name || '').slice(0, 200), userId: String(user.id) }
  })

  const publicUrl = `/api/upload/${r2Key}`

  try {
    await c.env.DB.prepare(
      'INSERT INTO files (school_id, user_id, filename, original_name, mime_type, size, r2_key) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(user.school_id || 1, user.id, r2Key, String(file.name || '').slice(0, 200), detected, file.size, r2Key).run()
  } catch (e) {
    // DBに残らないファイルは学校判定ができず越境の穴になるため、実体も消して失敗にする
    console.error('File DB insert failed:', e)
    await c.env.R2.delete(r2Key).catch(() => {})
    return c.json({ error: 'アップロードに失敗しました。もう一度お試しください' }, 500)
  }

  return c.json({
    success: true,
    url: publicUrl,
    filename: file.name,
    mime_type: detected,
    size: file.size
  })
})

// ファイル取得: キーを知っているだけでは読めない。
// 本人・先生/管理者・そのファイルを参照する投稿を見られる人・
// そのファイルを参照するメッセージのスレッドメンバー・アバター利用者のみ。
upload.get('/:key{.+}', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const key = c.req.param('key')
  if (!/^uploads\/[0-9]+\/[A-Za-z0-9._-]+$/.test(key)) return c.json({ error: '見つかりません' }, 404)
  const url = `/api/upload/${key}`

  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))

  // 他校のファイルは先生・管理者でも絶対に読めない
  const fileRow = await c.env.DB.prepare('SELECT user_id, school_id FROM files WHERE r2_key = ?').bind(key).first<any>().catch(() => null)
  if (fileRow && (fileRow.school_id || 1) !== (user.school_id || 1)) {
    await recordCrossSchoolAttempt(c, user, {
      kind: 'file', targetSchoolId: fileRow.school_id,
      detail: `他校ファイル ${key} へアクセス`, dedupeKey: `file:${key}`,
    })
    return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
  }
  if (!fileRow) {
    // files行が無い旧ファイルはキー内のアップロード者の所属校で判定する
    const ownerId = parseInt(key.split('/')[1])
    const owner = await c.env.DB.prepare('SELECT school_id FROM users WHERE id = ?').bind(ownerId).first<any>().catch(() => null)
    if (owner && (owner.school_id || 1) !== (user.school_id || 1)) {
      await recordCrossSchoolAttempt(c, user, {
        kind: 'file', targetSchoolId: owner.school_id,
        detail: `他校ファイル ${key} へアクセス`, dedupeKey: `file:${key}`,
      })
      return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
    }
    if (!owner) return c.json({ error: '見つかりません' }, 404)
  }
  let allowed = isStaff && !!fileRow
  if (!allowed && fileRow && fileRow.user_id === user.id) allowed = true
  if (!allowed) {
    // 投稿から参照されている場合: 全校向けカテゴリ、または自分の所属カテゴリの投稿なら可
    const post = await c.env.DB.prepare(
      'SELECT category, target FROM posts WHERE file_url = ? AND school_id = ? LIMIT 1'
    ).bind(url, user.school_id || 1).first<any>().catch(() => null)
    if (post) {
      if (['bulletin', 'school_notice', 'lost_item'].includes(post.category)) allowed = true
      else if (post.category === 'club' && user.club && post.target === user.club) allowed = true
      else if (post.category === 'committee' && user.committee && post.target === user.committee) allowed = true
      else if (post.category === 'class' && user.grade && user.class_num) {
        const now = new Date()
        const schoolYear = now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1
        const ownKeys = [`${user.grade}-${user.class_num}`, `${schoolYear - Number(user.grade) + 1}-${user.class_num}`]
        if (ownKeys.includes(String(post.target))) allowed = true
      }
    }
  }
  if (!allowed) {
    // メッセージから参照されている場合: スレッドメンバーなら可
    const msg = await c.env.DB.prepare(
      `SELECT m.id FROM messages m JOIN thread_members tm ON tm.thread_id = m.thread_id
       WHERE m.file_url = ? AND m.school_id = ? AND tm.user_id = ? AND m.is_deleted = 0 LIMIT 1`
    ).bind(url, user.school_id || 1, user.id).first<any>().catch(() => null)
    if (msg) allowed = true
  }
  if (!allowed) {
    // アバターとして使われている画像は校内表示用に可
    const avatar = await c.env.DB.prepare('SELECT id FROM users WHERE avatar_url = ? AND school_id = ? LIMIT 1').bind(url, user.school_id || 1).first<any>().catch(() => null)
    if (avatar) allowed = true
  }
  if (!allowed) return c.json({ error: '見つかりません' }, 404)

  const object = await c.env.R2.get(key)
  if (!object) return c.json({ error: '見つかりません' }, 404)

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  // 保存済みContent-Typeが許可形式以外なら強制的にダウンロード扱いにする
  const ct = headers.get('Content-Type') || ''
  if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'].includes(ct)) {
    headers.set('Content-Type', 'application/octet-stream')
    headers.set('Content-Disposition', 'attachment')
  }
  headers.set('Cache-Control', 'private, no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox")

  return new Response(object.body, { headers })
})

// ファイル削除
upload.delete('/:key{.+}', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const key = c.req.param('key')
  if (!/^uploads\/[0-9]+\/[A-Za-z0-9._-]+$/.test(key)) return c.json({ error: '見つかりません' }, 404)
  const file = await c.env.DB.prepare(
    'SELECT * FROM files WHERE r2_key = ?'
  ).bind(key).first<any>()

  if (!file) return c.json({ error: '見つかりません' }, 404)
  if ((file.school_id || 1) !== (user.school_id || 1)) {
    await recordCrossSchoolAttempt(c, user, {
      kind: 'file', targetSchoolId: file.school_id,
      detail: `他校ファイル ${key} の削除を試行`, dedupeKey: `file-delete:${key}`,
    })
    return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
  }
  if (file.user_id !== user.id) {
    const roles = await getUserRoles(c.env.DB, user.id)
    const isAdmin = roles.includes('admin')
    if (!isAdmin) return c.json({ error: '見つかりません' }, 404)
  }

  await c.env.R2.delete(key)
  await c.env.DB.prepare('DELETE FROM files WHERE r2_key = ? AND school_id = ?').bind(key, user.school_id || 1).run()
  await auditLog(c.env.DB, user.id, 'file_delete', key)

  return c.json({ success: true })
})

export default upload
