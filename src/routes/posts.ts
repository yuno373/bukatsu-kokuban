import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import webpush from 'web-push'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, checkLen, isValidFileUrl, auditLog, isOwnSchoolFileUrl } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate } from '../cache'
import { sendPushToRow } from '../push'
import { listNoticesForSchool } from '../operator-notices'

type Bindings = { DB: any }

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || ''
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || ''
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)
}

const posts = new Hono<{ Bindings: Bindings }>()

async function getUser(c: any) { return getAuthUser(c) }

let _postClaimsEnsured: Promise<void> | null = null
function ensurePostClaimsTable(db: any): Promise<void> {
  if (!_postClaimsEnsured) {
    _postClaimsEnsured = db.prepare(`CREATE TABLE IF NOT EXISTS post_claims (post_id INTEGER, user_id INTEGER, school_id INTEGER DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (post_id, user_id))`).run()
      .then(() => undefined)
      .catch((e: any) => { _postClaimsEnsured = null; throw e })
  }
  return _postClaimsEnsured
}

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }

const POST_CATEGORIES = ['bulletin', 'school_notice', 'lost_item', 'club', 'committee', 'class']

function ownClassKeys(user: any): string[] {
  if (!user.grade || !user.class_num) return []
  const now = new Date()
  const schoolYear = now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1
  return [`${user.grade}-${user.class_num}`, `${schoolYear - Number(user.grade) + 1}-${user.class_num}`]
}

// 投稿を見られるか（画面で見えない範囲はAPIでも読めないようにする）
function canViewPost(user: any, roles: string[], category: string, target: any): boolean {
  if (roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))) return true
  if (['bulletin', 'school_notice', 'lost_item'].includes(category)) return true
  if (category === 'club') return !!user.club && target === user.club
  if (category === 'committee') return !!user.committee && target === user.committee
  if (category === 'class') return ownClassKeys(user).includes(String(target))
  return false
}

posts.get('/', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const category = c.req.query('category') || 'bulletin'
  if (!POST_CATEGORIES.includes(category)) return c.json({ error: 'カテゴリが正しくありません' }, 400)
  const target = c.req.query('target')
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  if (!isStaff && ['club', 'committee', 'class'].includes(category)) {
    // 自分の所属以外は指定があっても読めない。target未指定時は自分の所属に絞る
    const own = category === 'club' ? user.club : category === 'committee' ? user.committee : ownClassKeys(user)[0]
    if (!own) return c.json({ posts: [], page: 1, limit: 20 })
    if (target && !canViewPost(user, roles, category, target)) return c.json({ error: '権限がありません' }, 403)
  }
  const page = Math.min(100, Math.max(1, parseInt(c.req.query('page') || '1') || 1))
  const limit = 20
  const offset = (page - 1) * limit

  // 掲示板は運営管理者からのお知らせだけ（学校側は見るだけ）
  if (category === 'bulletin') {
    const notices = await listNoticesForSchool(c.env.DB, user.school_id || 1, limit, offset)
    return c.json({ posts: notices, page, limit })
  }

  let query = `SELECT p.*, u.name as author_name, u.role as author_role FROM posts p JOIN users u ON p.author_id = u.id AND u.school_id = p.school_id WHERE p.school_id = ? AND p.category = ? AND (p.expires_at IS NULL OR p.expires_at > datetime("now"))`
  let params: any[] = [user.school_id || 1, category]

  if (target) {
    query += ' AND p.target = ?'
    params.push(target)
  } else if (!isStaff && category === 'class') {
    const keys = ownClassKeys(user)
    query += ` AND p.target IN (${keys.map(() => '?').join(',')})`
    params.push(...keys)
  } else if (!isStaff && category === 'club') {
    query += ' AND p.target = ?'
    params.push(user.club)
  } else if (!isStaff && category === 'committee') {
    query += ' AND p.target = ?'
    params.push(user.committee)
  }

  query += ' ORDER BY p.created_at DESC LIMIT ? OFFSET ?'
  params.push(limit, offset)

  // 投稿一覧＋リアクション集計は全ユーザー共通なので45秒共有キャッシュ。
  // 朝に300人が一斉に開いてもD1を読むのは1回だけになる。
  const cacheKey = `posts:${user.school_id || 1}:${category}:${params.slice(2, -2).join(',')}:${page}`
  const shared = await cached(cacheKey, 90_000, async () => {
    const postList = await c.env.DB.prepare(query).bind(...params).all<any>()
    const postIds = postList.results.map((p: any) => p.id)
    let reactionMap: Record<number, any[]> = {}
    let claimCountMap: Record<number, number> = {}
    if (postIds.length > 0) {
      const placeholders = postIds.map(() => '?').join(',')
      const needClaims = category === 'lost_item'
      if (needClaims) await ensurePostClaimsTable(c.env.DB)
      const [reactions, claimCounts] = await Promise.all([
        c.env.DB.prepare(
          `SELECT post_id, emoji, COUNT(*) as count FROM reactions WHERE post_id IN (${placeholders}) GROUP BY post_id, emoji`
        ).bind(...postIds).all<any>(),
        needClaims
          ? c.env.DB.prepare(`SELECT post_id, COUNT(*) as cnt FROM post_claims WHERE post_id IN (${placeholders}) GROUP BY post_id`).bind(...postIds).all<any>()
          : Promise.resolve({ results: [] as any[] }),
      ])
      reactions.results.forEach((r: any) => {
        if (!reactionMap[r.post_id]) reactionMap[r.post_id] = []
        reactionMap[r.post_id].push({ emoji: r.emoji, count: r.count })
      })
      claimCounts.results.forEach((r: any) => { claimCountMap[r.post_id] = r.cnt })
    }
    return { results: postList.results, reactionMap, claimCountMap }
  })
  const postIds = shared.results.map((p: any) => p.id)
  let enriched = shared.results
  if (postIds.length > 0) {
    const placeholders = postIds.map(() => '?').join(',')
    const needClaims = category === 'lost_item'
    // 自分の既読・申告だけは個人ごとに取得（インデックスで最大20行）
    const [reads, myClaims] = await Promise.all([
      cached(`postreads:${user.id}:${postIds.join(',')}`, 90_000, async () => c.env.DB.prepare(
        `SELECT post_id FROM post_reads WHERE post_id IN (${placeholders}) AND user_id = ?`
      ).bind(...postIds, user.id).all<any>()),
      needClaims
        ? c.env.DB.prepare(`SELECT post_id FROM post_claims WHERE post_id IN (${placeholders}) AND user_id = ?`).bind(...postIds, user.id).all<any>()
        : Promise.resolve({ results: [] as any[] }),
    ])
    const readSet = new Set(reads.results.map((r: any) => r.post_id))
    const myClaimSet = new Set(myClaims.results.map((r: any) => r.post_id))
    enriched = shared.results.map((p: any) => ({
      ...p,
      reactions: shared.reactionMap[p.id] || [],
      is_read: readSet.has(p.id),
      claim_count: shared.claimCountMap[p.id] || 0,
      is_claimed: myClaimSet.has(p.id)
    }))
  }

  return c.json({ posts: enriched, page, limit })
})

posts.get('/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))

  const post = await c.env.DB.prepare(
    'SELECT p.*, u.name as author_name, u.role as author_role FROM posts p JOIN users u ON p.author_id = u.id AND u.school_id = p.school_id WHERE p.id = ? AND p.school_id = ?'
  ).bind(id, user.school_id || 1).first<any>()
  if (!post) return c.json({ error: '見つかりません' }, 404)

  const viewRoles = await getUserRoles(c.env.DB, user.id)
  if (post.author_id !== user.id && !canViewPost(user, viewRoles, post.category, post.target)) {
    return c.json({ error: '見つかりません' }, 404)
  }

  await c.env.DB.prepare(
    'INSERT OR IGNORE INTO post_reads (post_id, user_id) VALUES (?, ?)'
  ).bind(id, user.id).run()

  const reactions = await c.env.DB.prepare(
    'SELECT emoji, COUNT(*) as count FROM reactions WHERE post_id = ? GROUP BY emoji'
  ).bind(id).all<any>()

  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))

  let readCount = null
  if (isStaff) {
    const rc = await c.env.DB.prepare(
      'SELECT COUNT(*) as cnt FROM post_reads WHERE post_id = ?'
    ).bind(id).first<any>()
    readCount = rc?.cnt || 0

    const reactionDetails = await c.env.DB.prepare(
      'SELECT r.emoji, u.name FROM reactions r JOIN users u ON r.user_id = u.id WHERE r.post_id = ?'
    ).bind(id).all<any>()

    return c.json({ post: { ...post, reactions: reactions.results, readCount, reactionDetails: reactionDetails.results } })
  }

  return c.json({ post: { ...post, reactions: reactions.results, readCount } })
})

posts.post('/', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  if (!rateLimit(`post:${user.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json()
  const { category, target, title, content, file_url, file_type, expires_at, is_important } = body

  if (!POST_CATEGORIES.includes(category)) return c.json({ error: 'カテゴリが正しくありません' }, 400)
  if (!content) return c.json({ error: '内容が必要です' }, 400)
  for (const [v, max, label] of [[title, 200, 'タイトル'], [content, 5000, '内容'], [target, 100, '対象']] as const) {
    const err = checkLen(v, max, label)
    if (err) return c.json({ error: err }, 400)
  }
  if (!isValidFileUrl(file_url)) return c.json({ error: '添付ファイルが正しくありません' }, 400)
  if (file_url && !(await isOwnSchoolFileUrl(c.env.DB, file_url, user.school_id || 1))) return c.json({ error: '添付ファイルが正しくありません' }, 400)
  if (file_type && !['image', 'pdf'].includes(file_type)) return c.json({ error: '添付ファイルが正しくありません' }, 400)

  const roles = await getUserRoles(c.env.DB, user.id)
  const canPost = checkPostPermission(roles, user, category, target)
  if (!canPost) return c.json({ error: '投稿権限がありません' }, 403)

  // 最大2ヶ月、最低1日
  let finalExpires = expires_at || null
  if (finalExpires) {
    const expDate = new Date(finalExpires)
    const maxDate = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
    const minDate = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000)
    if (expDate > maxDate) finalExpires = maxDate.toISOString()
    if (expDate < minDate) finalExpires = minDate.toISOString()
  }

  await c.env.DB.prepare(
    'INSERT INTO posts (school_id, author_id, category, target, title, content, file_url, file_type, expires_at, is_important) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(user.school_id || 1, user.id, category, target || null, title || null, content, file_url || null, file_type || null, finalExpires, is_important ? 1 : 0).run()

  cacheInvalidate(`posts:${user.school_id || 1}:`); cacheInvalidate('notif:'); cacheInvalidate('notifcount:')
  const newPost = await c.env.DB.prepare('SELECT last_insert_rowid() as id').first<any>()

  // DB通知レコード＋プッシュ通知を送信
  try {
    const notifMessage = title || content
    const notifType = category + (target ? ':' + target : '')
    let targetUsers: any[] = []
    if (category === 'school_notice') {
      targetUsers = (await c.env.DB.prepare("SELECT id FROM users WHERE school_id = ?").bind(user.school_id || 1).all<any>()).results
    } else if ((category === 'club' || category === 'committee') && target) {
      targetUsers = (await c.env.DB.prepare(`SELECT id FROM users WHERE school_id = ? AND ${category} = ?`).bind(user.school_id || 1, target).all<any>()).results
    }
    if (targetUsers.length > 0) {
      Promise.all(targetUsers.map(u =>
        c.env.DB.prepare('INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, ?, ?, ?, ?)').bind(user.school_id || 1, u.id, notifType, notifMessage, '', user.id).run()
      )).catch(() => {})
    }
    if (vapidPublicKey) {
      let pushSql: string|undefined, pushParams: any[] = []
      if (category === 'school_notice') {
        pushSql = "SELECT ns.user_id, ns.push_subscription FROM notification_settings ns JOIN users u ON u.id = ns.user_id WHERE u.school_id = ? AND ns.school_notice_enabled = 1 AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''"
        pushParams = [user.school_id || 1]
      } else if ((category === 'club' || category === 'committee') && target) {
        pushSql = `SELECT ns.user_id, ns.push_subscription FROM notification_settings ns JOIN users u ON ns.user_id = u.id WHERE ns.${category}_post_enabled = 1 AND ns.push_subscription IS NOT NULL AND ns.push_subscription != '' AND u.school_id = ? AND u.${category} = ?`
        pushParams = [user.school_id || 1, target]
      }
      if (pushSql) {
        const pushRows = await c.env.DB.prepare(pushSql).bind(...pushParams).all<any>()
        const pushPayload = JSON.stringify({ title: '部活動黒板', body: notifMessage, type: 'post' })
        Promise.allSettled(pushRows.results.map((pu: any) => sendPushToRow(c.env.DB, pu, pushPayload))).catch(() => {})
      }
    }
  } catch {}

  return c.json({ success: true, id: newPost?.id })
})

// 忘れ物「私のです」申請
posts.post('/:id/claim', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))

  const post = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ? AND category = ? AND school_id = ?').bind(id, 'lost_item', user.school_id || 1).first<any>()
  if (!post) return c.json({ error: '見つかりません' }, 404)

  await ensurePostClaimsTable(c.env.DB)

  const existing = await c.env.DB.prepare('SELECT * FROM post_claims WHERE post_id = ? AND user_id = ?').bind(id, user.id).first()
  if (existing) {
    await c.env.DB.prepare('DELETE FROM post_claims WHERE post_id = ? AND user_id = ?').bind(id, user.id).run()
    return c.json({ action: 'unclaimed' })
  }
  await c.env.DB.prepare('INSERT INTO post_claims (post_id, user_id, school_id) VALUES (?, ?, ?)').bind(id, user.id, user.school_id || 1).run()
  cacheInvalidate(`posts:${user.school_id || 1}:`)
  return c.json({ action: 'claimed' })
})

// 忘れ物 申請者一覧（投稿者のみ）
posts.get('/:id/claims', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))

  const post = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!post) return c.json({ error: '見つかりません' }, 404)
  if (post.author_id !== user.id) return c.json({ error: '権限がありません' }, 403)

  const claims = await c.env.DB.prepare(
    'SELECT pc.user_id, u.name, u.grade, u.class_num, u.number, pc.created_at FROM post_claims pc JOIN users u ON pc.user_id = u.id WHERE pc.post_id = ? ORDER BY pc.created_at ASC'
  ).bind(id).all<any>()
  return c.json({ claims: claims.results })
})

posts.put('/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))

  const post = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!post) return c.json({ error: '見つかりません' }, 404)

  if (post.category === 'bulletin') return c.json({ error: '掲示板は運営管理者のお知らせです。学校側では編集できません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  if (post.author_id !== user.id && !isStaff) {
    return c.json({ error: '編集権限がありません' }, 403)
  }

  const body = await c.req.json()
  const { title, content, expires_at, is_important } = body
  for (const [v, max, label] of [[title, 200, 'タイトル'], [content, 5000, '内容']] as const) {
    const err = checkLen(v, max, label)
    if (err) return c.json({ error: err }, 400)
  }

  let fields: string[] = ['updated_at = datetime("now")']
  let params: any[] = []
  if (title !== undefined) { fields.push('title = ?'); params.push(title) }
  if (content !== undefined) { fields.push('content = ?'); params.push(content) }
  if (expires_at !== undefined) { fields.push('expires_at = ?'); params.push(expires_at) }
  if (is_important !== undefined) { fields.push('is_important = ?'); params.push(is_important ? 1 : 0) }
  params.push(id)

  await c.env.DB.prepare(`UPDATE posts SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`).bind(...params, user.school_id || 1).run()
  cacheInvalidate(`posts:${user.school_id || 1}:`)
  return c.json({ success: true })
})

posts.delete('/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))

  const post = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!post) return c.json({ error: '見つかりません' }, 404)

  if (post.category === 'bulletin') return c.json({ error: '掲示板は運営管理者のお知らせです。学校側では削除できません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  if (post.author_id !== user.id && !isStaff) {
    return c.json({ error: '削除権限がありません' }, 403)
  }

  await c.env.DB.prepare('DELETE FROM posts WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).run()
  cacheInvalidate(`posts:${user.school_id || 1}:`)
  return c.json({ success: true })
})

posts.delete('/', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  if (!user || !isStaff) return c.json({ error: '権限がありません' }, 403)

  const { ids } = await c.req.json()
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every((i: any) => Number.isInteger(i))) return c.json({ error: 'IDリストが必要です' }, 400)

  const placeholders = ids.map(() => '?').join(',')
  await c.env.DB.prepare(`DELETE FROM posts WHERE school_id = ? AND category != 'bulletin' AND id IN (${placeholders})`).bind(user.school_id || 1, ...ids).run()
  cacheInvalidate(`posts:${user.school_id || 1}:`)
  return c.json({ success: true })
})

posts.post('/:id/react', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))
  const { emoji } = await c.req.json()
  const ALLOWED_EMOJI = ['👍', '❤️', '😊', '😂', '🎉', '👏', '🙏', '😮', '😢', '🔥', '⭐', '💯', '👀', '✅', '🙌', '💪']
  if (!ALLOWED_EMOJI.includes(emoji)) return c.json({ error: 'リアクションが正しくありません' }, 400)
  if (!rateLimit(`react:${user.id}`, 120, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const targetPost = await c.env.DB.prepare('SELECT category, target, author_id FROM posts WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!targetPost) return c.json({ error: '見つかりません' }, 404)
  if (targetPost.category === 'bulletin') return c.json({ error: '掲示板は見るだけです' }, 403)
  const reactRoles = await getUserRoles(c.env.DB, user.id)
  if (targetPost.author_id !== user.id && !canViewPost(user, reactRoles, targetPost.category, targetPost.target)) {
    return c.json({ error: '見つかりません' }, 404)
  }

  const existing = await c.env.DB.prepare(
    'SELECT * FROM reactions WHERE post_id = ? AND user_id = ? AND emoji = ?'
  ).bind(id, user.id, emoji).first()

  if (existing) {
    await c.env.DB.prepare('DELETE FROM reactions WHERE post_id = ? AND user_id = ? AND emoji = ?')
      .bind(id, user.id, emoji).run()
    cacheInvalidate(`posts:${user.school_id || 1}:`)
    return c.json({ action: 'removed' })
  } else {
    await c.env.DB.prepare('INSERT INTO reactions (post_id, user_id, emoji) VALUES (?, ?, ?)')
      .bind(id, user.id, emoji).run()
    cacheInvalidate(`posts:${user.school_id || 1}:`)
    return c.json({ action: 'added' })
  }
})

// 既読ユーザー一覧（管理者・先生・投稿者）
posts.get('/:id/readers', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const id = parseInt(c.req.param('id'))

  const post = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!post) return c.json({ error: '見つかりません' }, 404)

  const roles = await getUserRoles(c.env.DB, user.id)
  const isStaff = roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  if (post.author_id !== user.id && !isStaff) {
    return c.json({ error: '権限がありません' }, 403)
  }

  const readers = await c.env.DB.prepare(
    'SELECT u.id, u.name, u.role, pr.read_at FROM post_reads pr JOIN users u ON pr.user_id = u.id WHERE pr.post_id = ? ORDER BY pr.read_at ASC'
  ).bind(id).all<any>()

  return c.json({ readers: readers.results })
})

function checkPostPermission(roles: string[], user: any, category: string, target: string): boolean {
  // 掲示板は運営管理者だけ（学校側は管理者・先生・生徒とも投稿できない）
  if (category === 'bulletin') return false
  // 上中連絡は管理者と先生のみ
  if (category === 'school_notice') return roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))
  // 管理者と先生は全カテゴリに投稿可
  if (roles.some((r: string) => ['admin', 'sub_admin', 'teacher'].includes(r))) return true
  // 生徒会は club/committee/lost_item に投稿可
  const isStudentCouncil = roles.includes('student_council')
  if (isStudentCouncil && ['club', 'committee', 'lost_item'].includes(category)) return true
  // 忘れ物: 部長・委員長・副部長・副委員長
  if (category === 'lost_item') {
    return roles.some((r: string) => ['captain', 'chairman', 'vice_captain', 'vice_chairman'].includes(r))
  }
  // 部活動: 自分の部活の部長・副部長のみ
  if (category === 'club') {
    return roles.some((r: string) => ['captain', 'vice_captain'].includes(r)) && user.club === target
  }
  // 委員会: 自分の委員会の委員長・副委員長のみ
  if (category === 'committee') {
    return roles.some((r: string) => ['chairman', 'vice_chairman'].includes(r)) && user.committee === target
  }
  // クラス掲示板は自分のクラスだけ投稿可
  if (category === 'class') return ownClassKeys(user).includes(String(target))
  return false
}

export default posts
