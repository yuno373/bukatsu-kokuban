import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, checkLen } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate } from '../cache'
import { hasCrossSchoolUserIds, CROSS_SCHOOL_ERROR } from '../cross-school-guard'
import { isPEChecklistEnabled } from '../feature-flags'

type Bindings = { DB: any }
const checklist = new Hono<{ Bindings: Bindings }>()

async function getUser(c: any) { return getAuthUser(c) }

async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }

function isManager(roles: string[]): boolean {
  return roles.some((r: string) => ['admin', 'teacher', 'chairman', 'vice_chairman'].includes(r))
}

function isPEMember(user: any): boolean {
  return user.committee === '体育委員会'
}


async function requirePE(c: any, user: any): Promise<boolean> {
  const roles = await getUserRoles(c.env.DB, user.id)
  return isPEMember(user) || isManager(roles)
}

// 学校ごとにオフにできる。オフの学校ではAPI自体を止める（自校・他校とも）
checklist.use('*', async (c, next) => {
  const user = await getUser(c)
  if (user && !(await isPEChecklistEnabled(c.env.DB, user.school_id || 1))) {
    return c.json({ error: '用具確認はこの学校では使えません', code: 'pe_checklist_disabled' }, 403)
  }
  await next()
})

// チェックリスト項目一覧
checklist.get('/items', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)

  const items = await c.env.DB.prepare(
    'SELECT pci.*, u.name as last_checked_by_name FROM pe_checklist_items pci LEFT JOIN users u ON pci.last_checked_by = u.id WHERE pci.school_id = ? ORDER BY pci.name'
  ).bind(user.school_id || 1).all<any>()

  const roles = await getUserRoles(c.env.DB, user.id)
  const canCheck = isPEMember(user) || isManager(roles)

  // 各項目の貸出中数
  const enriched = await Promise.all(items.results.map(async (item: any) => {
    const activeRentals = await c.env.DB.prepare(
      'SELECT COUNT(*) as cnt FROM pe_rentals WHERE item_id = ? AND returned_at IS NULL'
    ).bind(item.id).first<any>()
    const st = item.checked === 1 ? 'ok' : item.checked === 2 ? 'ng' : null
    return {
      id: item.id,
      name: item.name,
      total_count: item.total_count,
      status: st,
      can_check: canCheck,
      location: item.location || '',
      last_checker: item.last_checked_by_name || null,
      last_checked: item.last_checked_at || null,
      active_rentals: activeRentals?.cnt || 0
    }
  }))

  return c.json({ items: enriched })
})

// チェックリスト項目追加（管理者・先生・委員長・副委員長）
checklist.post('/items', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isManager(roles)) return c.json({ error: '権限がありません' }, 403)

  const { name, total_count } = await c.req.json()
  if (!name || String(name).length > 100) return c.json({ error: '名前を100文字以内で入力してください' }, 400)
  if (total_count !== undefined && (!Number.isInteger(total_count) || total_count < 0 || total_count > 10000)) return c.json({ error: '数が正しくありません' }, 400)

  await c.env.DB.prepare(
    'INSERT INTO pe_checklist_items (school_id, name, total_count, checked, created_by) VALUES (?, ?, ?, 0, ?)'
  ).bind(user.school_id || 1, name, total_count || 1, user.id).run()

  return c.json({ success: true })
})

// チェックリスト項目編集（管理者・先生・委員長・副委員長）
checklist.put('/items/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isManager(roles)) return c.json({ error: '権限がありません' }, 403)

  const id = parseInt(c.req.param('id'))
  const { name, total_count } = await c.req.json()

  await c.env.DB.prepare(
    'UPDATE pe_checklist_items SET name = ?, total_count = ? WHERE id = ? AND school_id = ?'
  ).bind(name, total_count || 1, id, user.school_id || 1).run()

  return c.json({ success: true })
})

// チェックリスト項目削除
checklist.delete('/items/:id', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: '権限がありません' }, 403)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isManager(roles)) return c.json({ error: '権限がありません' }, 403)

  const id = parseInt(c.req.param('id'))
  await c.env.DB.prepare('DELETE FROM pe_checklist_items WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).run()
  return c.json({ success: true })
})

// チェック状態の切り替え（体育委員会所属なら誰でも可）
checklist.post('/items/:id/check', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const roles = await getUserRoles(c.env.DB, user.id)
  if (!isPEMember(user) && !isManager(roles)) {
    return c.json({ error: '体育委員会のみチェックできます' }, 403)
  }
  const id = parseInt(c.req.param('id'))
  const { status } = await c.req.json()
  const newChecked = status === 'ok' ? 1 : status === 'ng' ? 2 : 0
  const item = await c.env.DB.prepare('SELECT * FROM pe_checklist_items WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!item) return c.json({ error: '見つかりません' }, 404)
  await c.env.DB.prepare(
    'UPDATE pe_checklist_items SET checked = ?, last_checked_by = ?, last_checked_at = datetime("now") WHERE id = ? AND school_id = ?'
  ).bind(newChecked, user.id, id, user.school_id || 1).run()
  await c.env.DB.prepare(
    'INSERT INTO pe_checklist_logs (item_id, user_id, checked) VALUES (?, ?, ?)'
  ).bind(id, user.id, newChecked).run()
  return c.json({ success: true, status, checked_by: user.name, checked_at: new Date().toISOString() })
})

// 互換性: 既存のtoggleエンドポイント
checklist.post('/items/:id/toggle', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  const roles = await getUserRoles(c.env.DB, user.id)

  // 体育委員会所属か管理者・先生かチェック
  if (!isPEMember(user) && !isManager(roles)) {
    return c.json({ error: '体育委員会のみチェックできます' }, 403)
  }

  const id = parseInt(c.req.param('id'))
  const item = await c.env.DB.prepare('SELECT * FROM pe_checklist_items WHERE id = ? AND school_id = ?').bind(id, user.school_id || 1).first<any>()
  if (!item) return c.json({ error: '見つかりません' }, 404)

  const newChecked = item.checked ? 0 : 1

  await c.env.DB.prepare(
    'UPDATE pe_checklist_items SET checked = ?, last_checked_by = ?, last_checked_at = datetime("now") WHERE id = ? AND school_id = ?'
  ).bind(newChecked, user.id, id, user.school_id || 1).run()

  // ログ記録
  await c.env.DB.prepare(
    'INSERT INTO pe_checklist_logs (item_id, user_id, checked) VALUES (?, ?, ?)'
  ).bind(id, user.id, newChecked).run()

  return c.json({ success: true, checked: newChecked, checked_by: user.name, checked_at: new Date().toISOString() })
})

// チェック履歴
checklist.get('/items/:id/logs', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!(await requirePE(c, user))) return c.json({ error: '体育委員会のみ利用できます' }, 403)

  const id = parseInt(c.req.param('id'))
  const logs = await c.env.DB.prepare(`
    SELECT pcl.*, u.name as user_name
    FROM pe_checklist_logs pcl JOIN pe_checklist_items pci ON pci.id = pcl.item_id JOIN users u ON pcl.user_id = u.id
    WHERE pcl.item_id = ? AND pci.school_id = ?
    ORDER BY pcl.checked_at DESC LIMIT 20
  `).bind(id, user.school_id || 1).all<any>()

  return c.json({ logs: logs.results })
})

// 全点検履歴
checklist.get('/history', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!(await requirePE(c, user))) return c.json({ error: '体育委員会のみ利用できます' }, 403)
  const history = await c.env.DB.prepare(`
    SELECT pcl.*, pci.name as item_name, u.name as checker_name
    FROM pe_checklist_logs pcl
    JOIN pe_checklist_items pci ON pcl.item_id = pci.id
    JOIN users u ON pcl.user_id = u.id
    WHERE pci.school_id = ?
    ORDER BY pcl.checked_at DESC LIMIT 50
  `).bind(user.school_id || 1).all<any>()
  return c.json({ history: history.results.map(h => ({
    item_name: h.item_name,
    checker_name: h.checker_name,
    status: h.checked ? 'ok' : 'ng',
    created_at: h.checked_at
  })) })
})

// 貸出し記録
checklist.post('/rentals', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!(await requirePE(c, user))) return c.json({ error: '体育委員会のみ利用できます' }, 403)

  try { await c.env.DB.prepare('ALTER TABLE pe_rentals ADD COLUMN notes TEXT').run() } catch {}

  if (!rateLimit(`rental:${user.id}`, 60, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const { item_id, borrower_name, borrower_user_id, borrower_id, count, notes } = await c.req.json()
  if (!item_id) return c.json({ error: '必要な情報が不足しています' }, 400)
  for (const [v, max, label] of [[borrower_name, 50, '名前'], [notes, 500, 'メモ']] as const) {
    const err = checkLen(v, max, label)
    if (err) return c.json({ error: err }, 400)
  }
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 1000)) return c.json({ error: '数が正しくありません' }, 400)

  let finalBorrowerName = borrower_name || ''
  const finalBorrowerUserId = borrower_user_id || borrower_id || null

  // 借用者IDが指定されたら名前の有無にかかわらず自校ユーザーか検証する
  if (finalBorrowerUserId && await hasCrossSchoolUserIds(c, user, [finalBorrowerUserId], 'rental_borrower')) {
    return c.json({ error: CROSS_SCHOOL_ERROR, code: 'cross_school_blocked' }, 403)
  }
  if (finalBorrowerUserId) {
    const u = await c.env.DB.prepare('SELECT name FROM users WHERE id = ? AND school_id = ?').bind(finalBorrowerUserId, user.school_id || 1).first<any>()
    if (!u) return c.json({ error: '借りる人が見つかりません' }, 404)
    if (!finalBorrowerName) finalBorrowerName = u.name
  }
  if (!finalBorrowerName) return c.json({ error: '借りる人の名前が必要です' }, 400)

  const rentalItem = await c.env.DB.prepare('SELECT id FROM pe_checklist_items WHERE id = ? AND school_id = ?').bind(item_id, user.school_id || 1).first<any>()
  if (!rentalItem) return c.json({ error: '備品が見つかりません' }, 404)
  await c.env.DB.prepare(
    'INSERT INTO pe_rentals (school_id, item_id, borrower_name, borrower_user_id, count, notes) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(user.school_id || 1, item_id, finalBorrowerName, finalBorrowerUserId, count || 1, notes || null).run()

  return c.json({ success: true })
})

// 返却
checklist.post('/rentals/:id/return', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!(await requirePE(c, user))) return c.json({ error: '体育委員会のみ利用できます' }, 403)

  const id = parseInt(c.req.param('id'))
  await c.env.DB.prepare(
    'UPDATE pe_rentals SET returned_at = datetime("now") WHERE id = ? AND school_id = ? AND returned_at IS NULL'
  ).bind(id, user.school_id || 1).run()

  return c.json({ success: true })
})

// PUT互換性
checklist.put('/rentals/:id/return', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!(await requirePE(c, user))) return c.json({ error: '体育委員会のみ利用できます' }, 403)

  const id = parseInt(c.req.param('id'))
  await c.env.DB.prepare(
    'UPDATE pe_rentals SET returned_at = datetime("now") WHERE id = ? AND school_id = ? AND returned_at IS NULL'
  ).bind(id, user.school_id || 1).run()

  return c.json({ success: true })
})

// 貸出し一覧
checklist.get('/rentals', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  if (!(await requirePE(c, user))) return c.json({ error: '体育委員会のみ利用できます' }, 403)

  const rentals = await c.env.DB.prepare(`
    SELECT pr.*, pci.name as item_name, pci.total_count,
      (SELECT COUNT(*) FROM pe_rentals pr2 WHERE pr2.item_id = pr.item_id AND pr2.school_id = pr.school_id AND pr2.returned_at IS NULL) as active_rentals,
      u.name as user_name
    FROM pe_rentals pr
    JOIN pe_checklist_items pci ON pr.item_id = pci.id AND pci.school_id = pr.school_id
    LEFT JOIN users u ON pr.borrower_user_id = u.id AND u.school_id = pr.school_id
    WHERE pr.school_id = ? AND pci.school_id = ?
    ORDER BY pr.borrowed_at DESC LIMIT 50
  `).bind(user.school_id || 1, user.school_id || 1).all<any>()

  return c.json({ rentals: rentals.results.map(r => ({
    id: r.id, item_name: r.item_name, total_count: r.total_count, active_rentals: r.active_rentals || 0,
    borrower_name: r.borrower_name || r.user_name || '',
    borrowed_at: r.borrowed_at, returned_at: r.returned_at,
    notes: r.notes || '', count: r.count || 1
  })) })
})

export default checklist
