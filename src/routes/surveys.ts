import { Hono } from 'hono'
import { hashSessionId, rateLimit, RATE_LIMIT_ERROR, checkLen, auditLog } from '../security'
import { getAuthUser, getRolesCached, cached, cacheInvalidate } from '../cache'

type Bindings = { DB: any }
const surveys = new Hono<{ Bindings: Bindings }>()

// アンケート機能の公開フラグ。再開するときは true にするだけ（既存データは保持）。
// フロント側 public/static/app.js の SURVEY_ENABLED も合わせて切り替えること。
export const SURVEY_ENABLED = false
surveys.use('*', async (c, next) => {
  if (!SURVEY_ENABLED) return c.json({ error: 'アンケート機能は近日公開です', code: 'survey_coming_soon' }, 503)
  await next()
})

async function getUser(c: any) { return getAuthUser(c) }
async function getUserRoles(db: any, userId: number): Promise<string[]> { return getRolesCached(db, userId) }
const STAFF_ROLES = ['admin', 'sub_admin', 'teacher']
const isStaffRoles = (roles: string[]) => roles.some(r => STAFF_ROLES.includes(r))

// Googleフォーム／Microsoft Forms参考の拡張列（既存DBへ自動追加）
let _ensurePromise: Promise<void> | null = null
function ensureSurveyColumns(db: any): Promise<void> {
  if (!_ensurePromise) {
    _ensurePromise = (async () => {
      const alters = [
        "ALTER TABLE surveys ADD COLUMN theme_color TEXT DEFAULT 'green'",
        'ALTER TABLE surveys ADD COLUMN allow_edit INTEGER DEFAULT 0',
        'ALTER TABLE surveys ADD COLUMN is_anonymous INTEGER DEFAULT 0',
        'ALTER TABLE surveys ADD COLUMN thanks_message TEXT',
        'ALTER TABLE survey_questions ADD COLUMN is_required INTEGER',
        'ALTER TABLE survey_questions ADD COLUMN help_text TEXT',
        'ALTER TABLE survey_questions ADD COLUMN section_title TEXT',
        'ALTER TABLE survey_questions ADD COLUMN show_if TEXT',
        'ALTER TABLE survey_questions ADD COLUMN scale_labels TEXT',
      ]
      for (const sql of alters) await db.prepare(sql).run().catch(() => {})
      // 旧データ: 選択式は必須、自由記述は任意だったのでそのまま引き継ぐ
      await db.prepare(
        "UPDATE survey_questions SET is_required = CASE WHEN question_type = 'text' THEN 0 ELSE 1 END WHERE is_required IS NULL"
      ).run().catch(() => {})
    })().catch(e => { _ensurePromise = null; throw e })
  }
  return _ensurePromise
}

export const SURVEY_THEMES = ['green', 'blue', 'orange', 'purple', 'pink']
export const SURVEY_TYPES = ['single', 'multiple', 'dropdown', 'scale', 'text', 'date']
const CHOICE_TYPES = ['single', 'multiple', 'dropdown', 'scale']

// 保存形式は JSON（選択式は配列、自由記述は文字列）。旧形式の素の文字列も読めるようにする
export function parseSurveyAnswer(raw: any): any {
  if (raw === null || raw === undefined) return ''
  try { return JSON.parse(raw) } catch { return raw }
}
export function answerValues(raw: any): string[] {
  const v = parseSurveyAnswer(raw)
  if (Array.isArray(v)) return v.map(String)
  return v === '' || v === null || v === undefined ? [] : [String(v)]
}
export function questionOptions(q: any): string[] {
  if (q.question_type === 'scale') return ['1', '2', '3', '4', '5']
  try {
    const o = typeof q.options === 'string' ? JSON.parse(q.options || '[]') : (q.options || [])
    return Array.isArray(o) ? o.map(String) : []
  } catch { return [] }
}
export function parseShowIf(raw: any): { q: number; option: string } | null {
  if (!raw) return null
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (v && Number.isInteger(v.q) && typeof v.option === 'string') return v
  } catch {}
  return null
}
// 分岐: show_if.q は質問の並び順（0始まり）。その質問で option を選んだときだけ表示
export function visibleQuestionIndexes(questions: any[], answersByQid: Map<number, any>): boolean[] {
  return questions.map((q) => {
    const cond = parseShowIf(q.show_if)
    if (!cond) return true
    const ref = questions[cond.q]
    if (!ref) return true
    return answerValues(JSON.stringify(answersByQid.get(ref.id) ?? '')).includes(cond.option)
  })
}

function targetUserCondition(survey: any): { sql: string; binds: any[] } {
  if (!survey.target || survey.target === 'all') return { sql: '1=1', binds: [] }
  if (survey.target === 'class') {
    const [g, cn] = String(survey.target_value || '').split('-')
    return { sql: 'CAST(grade AS TEXT) = ? AND CAST(class_num AS TEXT) = ?', binds: [g || '', cn || ''] }
  }
  if (survey.target === 'club') return { sql: 'club = ?', binds: [survey.target_value] }
  if (survey.target === 'committee') return { sql: 'committee = ?', binds: [survey.target_value] }
  return { sql: '1=1', binds: [] }
}
function isTargetMatch(survey: any, user: any): boolean {
  if (!survey.target || survey.target === 'all') return true
  if (survey.target === 'class') return user.grade && user.class_num && `${user.grade}-${user.class_num}` === survey.target_value
  if (survey.target === 'club') return user.club === survey.target_value
  if (survey.target === 'committee') return user.committee === survey.target_value
  return true
}

// 質問1件の検証＋保存用に正規化。エラーなら文字列を返す
function normalizeQuestion(q: any, index: number): any {
  if (!q || !q.text || String(q.text).length > 500) return '質問文は500文字以内にしてください'
  const type = q.type || 'single'
  if (!SURVEY_TYPES.includes(type)) return '質問形式が正しくありません'
  let options: string[] | null = null
  if (CHOICE_TYPES.includes(type)) {
    if (type === 'scale') options = ['1', '2', '3', '4', '5']
    else {
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 20 ||
          q.options.some((o: any) => !String(o).trim() || String(o).length > 200)) {
        return '選択肢は2〜20個で入力してください'
      }
      options = q.options.map((o: any) => String(o).trim())
      if (new Set(options).size !== options.length) return '同じ選択肢が重なっています'
    }
  }
  for (const [v, max, label] of [[q.help_text, 500, '質問の説明'], [q.section_title, 100, '区切りの見出し']] as const) {
    const err = checkLen(v, max, label)
    if (err) return err
  }
  let showIf: string | null = null
  if (q.show_if) {
    const cond = parseShowIf(q.show_if)
    if (!cond || cond.q < 0 || cond.q >= index || !cond.option || cond.option.length > 200) {
      return '表示条件が正しくありません'
    }
    showIf = JSON.stringify(cond)
  }
  let scaleLabels: string | null = null
  if (type === 'scale' && Array.isArray(q.scale_labels)) {
    const [lo, hi] = q.scale_labels.map((s: any) => String(s || '').slice(0, 50))
    if (lo || hi) scaleLabels = JSON.stringify([lo, hi])
  }
  return {
    text: String(q.text).trim(), type, options,
    is_required: q.is_required === undefined ? (type === 'text' || type === 'date' ? 0 : 1) : (q.is_required ? 1 : 0),
    help_text: q.help_text ? String(q.help_text).trim() : null,
    section_title: q.section_title ? String(q.section_title).trim() : null,
    show_if: showIf, scale_labels: scaleLabels,
  }
}
function normalizeQuestions(questions: any): any[] | string {
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > 30) {
    return '質問は1〜30問にしてください'
  }
  const out: any[] = []
  for (let i = 0; i < questions.length; i++) {
    const n = normalizeQuestion(questions[i], i)
    if (typeof n === 'string') return `質問${i + 1}: ${n}`
    out.push(n)
  }
  return out
}
async function insertQuestions(db: any, surveyId: number, questions: any[]) {
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]
    await db.prepare(
      `INSERT INTO survey_questions (survey_id, question_text, question_type, options, order_num,
         is_required, help_text, section_title, show_if, scale_labels)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(surveyId, q.text, q.type, q.options ? JSON.stringify(q.options) : null, i,
      q.is_required, q.help_text, q.section_title, q.show_if, q.scale_labels).run()
  }
}
function surveySettings(body: any): any {
  const theme = SURVEY_THEMES.includes(body.theme_color) ? body.theme_color : 'green'
  return {
    theme_color: theme,
    allow_edit: body.allow_edit ? 1 : 0,
    is_anonymous: body.is_anonymous ? 1 : 0,
    thanks_message: body.thanks_message ? String(body.thanks_message).trim().slice(0, 500) : null,
  }
}

// アンケート一覧
surveys.get('/', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: 'ログインが必要です'}, 401)
await ensureSurveyColumns(c.env.DB)
const roles = await getUserRoles(c.env.DB, user.id)
const staff = isStaffRoles(roles)

const cachedList = await cached(`surveys:${user.school_id || 1}:${user.id}`, 90_000, async () => {
const r = await c.env.DB.prepare(`
SELECT s.*, u.name as creator_name,
(SELECT COUNT(*) FROM survey_questions WHERE survey_id = s.id) as question_count,
(SELECT COUNT(DISTINCT user_id) FROM survey_answers WHERE survey_id = s.id) as answer_count,
(SELECT COUNT(*) FROM survey_answers WHERE survey_id = s.id AND user_id =?) as my_answer_count
FROM surveys s JOIN users u ON s.created_by = u.id
WHERE s.school_id =? ${staff? '': 'AND (s.expires_at IS NULL OR s.expires_at > datetime("now"))'}
ORDER BY s.created_at DESC LIMIT 50
`).bind(user.id, user.school_id || 1).all<any>()
return staff? r.results: r.results.filter((s: any) => isTargetMatch(s, user))
})
return c.json({ surveys: cachedList})
})

// アンケート詳細（質問含む）
surveys.get('/:id', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: 'ログインが必要です'}, 401)
await ensureSurveyColumns(c.env.DB)
const id = parseInt(c.req.param('id'))

const survey = await c.env.DB.prepare(
'SELECT s.*, u.name as creator_name FROM surveys s JOIN users u ON s.created_by = u.id WHERE s.id =? AND s.school_id =?'
).bind(id, user.school_id || 1).first<any>()
if (!survey) return c.json({ error: '見つかりません'}, 404)

const roles = await getUserRoles(c.env.DB, user.id)
const staff = isStaffRoles(roles)
if (!staff && survey.created_by!== user.id &&!isTargetMatch(survey, user)) {
return c.json({ error: '見つかりません'}, 404)
}

const questions = await c.env.DB.prepare(
'SELECT * FROM survey_questions WHERE survey_id =? ORDER BY order_num ASC'
).bind(id).all<any>()
const myAnswers = await c.env.DB.prepare(
'SELECT * FROM survey_answers WHERE survey_id =? AND user_id =?'
).bind(id, user.id).all<any>()

let aggregation: any = null
if (staff) {
aggregation = {}
for (const q of questions.results) {
const answers = await c.env.DB.prepare(
'SELECT answer FROM survey_answers WHERE question_id =?'
).bind(q.id).all<any>()
const counts: Record<string, number> = {}
for (const a of answers.results) for (const v of answerValues(a.answer)) counts[v] = (counts[v] || 0) + 1
aggregation[q.id] = Object.entries(counts).map(([answer, cnt]) => ({ answer, cnt})).sort((a, b) => b.cnt - a.cnt)
}
}
return c.json({ survey, questions: questions.results, myAnswers: myAnswers.results, aggregation})
})

// アンケート作成（先生・副管理者・管理者のみ）
surveys.post('/', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: '権限がありません'}, 403)
await ensureSurveyColumns(c.env.DB)
const roles = await getUserRoles(c.env.DB, user.id)
if (!isStaffRoles(roles)) return c.json({ error: '権限がありません'}, 403)
if (!rateLimit(`survey-create:${user.id}`, 20, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR}, 429)

const body = await c.req.json()
const { title, description, questions, expires_at, target, target_value} = body
if (!title) return c.json({ error: 'タイトルが必要です'}, 400)
for (const [v, max, label] of [[title, 200, 'タイトル'], [description, 2000, '説明'], [target_value, 100, '対象'], [body.thanks_message, 500, 'お礼メッセージ']] as const) {
const err = checkLen(v, max, label)
if (err) return c.json({ error: err}, 400)
}
if (target && !['all', 'class', 'club', 'committee'].includes(target)) return c.json({ error: '対象が正しくありません'}, 400)
const normalized = normalizeQuestions(questions)
if (typeof normalized === 'string') return c.json({ error: normalized}, 400)
const settings = surveySettings(body)

const result = await c.env.DB.prepare(
`INSERT INTO surveys (school_id, title, description, created_by, expires_at, target, target_value,
theme_color, allow_edit, is_anonymous, thanks_message)
VALUES (?,?,?,?,?,?,?,?,?,?,?)`
).bind(user.school_id || 1, title, description || null, user.id, expires_at || null,
target || 'all', target_value || null,
settings.theme_color, settings.allow_edit, settings.is_anonymous, settings.thanks_message).run()
const surveyId = result.meta.last_row_id
await insertQuestions(c.env.DB, surveyId, normalized)

if (target!== 'all' && target_value && ['committee', 'club', 'class'].includes(target)) {
const content = 'アンケートがあります。学校連絡のアンケートタブから回答してください。' + (description? '\n\n' + description: '')
const postExpires = expires_at || new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()
await c.env.DB.prepare(
'INSERT INTO posts (school_id, author_id, category, target, title, content, expires_at, is_important) VALUES (?,?,?,?,?,?,?, 1)'
).bind(user.school_id || 1, user.id, target, target_value, '' + title, content, postExpires).run()
}
cacheInvalidate('surveys:')
return c.json({ success: true, survey_id: surveyId})
})

// コピーして作る（質問と設定だけ複製、回答は引き継がない）
surveys.post('/:id/duplicate', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: '権限がありません'}, 403)
await ensureSurveyColumns(c.env.DB)
const roles = await getUserRoles(c.env.DB, user.id)
if (!isStaffRoles(roles)) return c.json({ error: '権限がありません'}, 403)
if (!rateLimit(`survey-create:${user.id}`, 20, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR}, 429)
const id = parseInt(c.req.param('id'))
const src = await c.env.DB.prepare('SELECT * FROM surveys WHERE id =? AND school_id =?')
.bind(id, user.school_id || 1).first<any>()
if (!src) return c.json({ error: '見つかりません'}, 404)
if (src.created_by!== user.id &&!roles.includes('admin')) return c.json({ error: '権限がありません'}, 403)

const title = (String(src.title) + '（コピー）').slice(0, 200)
const result = await c.env.DB.prepare(
`INSERT INTO surveys (school_id, title, description, created_by, expires_at, target, target_value,
theme_color, allow_edit, is_anonymous, thanks_message)
VALUES (?,?,?,?, NULL,?,?,?,?,?,?)`
).bind(user.school_id || 1, title, src.description, user.id, src.target, src.target_value,
src.theme_color || 'green', src.allow_edit || 0, src.is_anonymous || 0, src.thanks_message).run()
const newId = result.meta.last_row_id
const qs = await c.env.DB.prepare(
'SELECT * FROM survey_questions WHERE survey_id =? ORDER BY order_num ASC'
).bind(id).all<any>()
await insertQuestions(c.env.DB, newId, qs.results.map((q: any) => ({
text: q.question_text, type: q.question_type, options: questionOptions(q),
is_required: q.is_required?? (q.question_type === 'text'? 0: 1),
help_text: q.help_text, section_title: q.section_title,
show_if: q.show_if, scale_labels: q.scale_labels,
})))
await auditLog(c.env.DB, user.id, 'survey_duplicate', `survey:${id}->${newId}`)
cacheInvalidate('surveys:')
return c.json({ success: true, survey_id: newId})
})

// アンケート編集（設定のみ、または質問ごと）
surveys.put('/:id', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: '権限がありません'}, 403)
await ensureSurveyColumns(c.env.DB)
const roles = await getUserRoles(c.env.DB, user.id)
if (!isStaffRoles(roles)) return c.json({ error: '権限がありません'}, 403)

const id = parseInt(c.req.param('id'))
const existing = await c.env.DB.prepare('SELECT * FROM surveys WHERE id =? AND school_id =?')
.bind(id, user.school_id || 1).first<any>()
if (!existing) return c.json({ error: '見つかりません'}, 404)
if (existing.created_by!== user.id &&!roles.includes('admin')) return c.json({ error: '権限がありません'}, 403)

const body = await c.req.json()
const { title, description, questions, expires_at, target, target_value} = body
if (title!== undefined) {
for (const [v, max, label] of [[title, 200, 'タイトル'], [description, 2000, '説明'], [body.thanks_message, 500, 'お礼メッセージ']] as const) {
const err = checkLen(v, max, label)
if (err) return c.json({ error: err}, 400)
}
if (!String(title).trim()) return c.json({ error: 'タイトルが必要です'}, 400)
if (target && !['all', 'class', 'club', 'committee'].includes(target)) return c.json({ error: '対象が正しくありません'}, 400)
const settings = surveySettings({...existing,...body})
await c.env.DB.prepare(
`UPDATE surveys SET title =?, description =?, expires_at =?, target =?, target_value =?,
theme_color =?, allow_edit =?, is_anonymous =?, thanks_message =?
WHERE id =? AND school_id =?`
).bind(title, description || null, expires_at || null, target || existing.target || 'all',
target_value!== undefined? target_value: existing.target_value,
settings.theme_color, settings.allow_edit, settings.is_anonymous, settings.thanks_message,
id, user.school_id || 1).run()
}
if (questions!== undefined) {
const normalized = normalizeQuestions(questions)
if (typeof normalized === 'string') return c.json({ error: normalized}, 400)
await c.env.DB.prepare('DELETE FROM survey_questions WHERE survey_id =?').bind(id).run()
await insertQuestions(c.env.DB, id, normalized)
}
cacheInvalidate('surveys:')
return c.json({ success: true})
})

// アンケート削除
surveys.delete('/:id', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: '権限がありません'}, 403)
await ensureSurveyColumns(c.env.DB)
const roles = await getUserRoles(c.env.DB, user.id)
if (!isStaffRoles(roles)) return c.json({ error: '権限がありません'}, 403)
const id = parseInt(c.req.param('id'))
const target = await c.env.DB.prepare('SELECT created_by FROM surveys WHERE id =? AND school_id =?')
.bind(id, user.school_id || 1).first<any>()
if (!target) return c.json({ error: '見つかりません'}, 404)
if (target.created_by!== user.id &&!roles.includes('admin')) return c.json({ error: '権限がありません'}, 403)
await c.env.DB.prepare('DELETE FROM surveys WHERE id =? AND school_id =?').bind(id, user.school_id || 1).run()
await auditLog(c.env.DB, user.id, 'survey_delete', `survey:${id}`)
cacheInvalidate('surveys:')
return c.json({ success: true})
})

// アンケート強制終了
surveys.post('/:id/close', async (c) => {
const user = await getUser(c)
if (!user) return c.json({ error: '権限がありません'}, 403)
await ensureSurveyColumns(c.env.DB)
const roles = await getUserRoles(c.env.DB, user.id)
if (!isStaffRoles(roles)) return c.json({ error: '権限がありません'}, 403)
const id = parseInt(c.req.param('id'))
const target = await c.env.DB.prepare('SELECT created_by FROM surveys WHERE id =? AND school_id =?')
.bind(id, user.school_id || 1).first<any>()
if (!target) return c.json({ error: '見つかりません'}, 404)
if (target.created_by!== user.id &&!roles.includes('admin')) return c.json({ error: '権限がありません'}, 403)
await c.env.DB.prepare("UPDATE surveys SET expires_at = datetime('now') WHERE id =? AND school_id =?")
.bind(id, user.school_id || 1).run()
cacheInvalidate('surveys:')
return c.json({ success: true})
})

// 回答送信（1人1回。allow_edit のときだけ直せる）
surveys.post('/:id/answers', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  await ensureSurveyColumns(c.env.DB)
  if (!rateLimit(`survey-answer:${user.id}`, 30, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const surveyId = parseInt(c.req.param('id'))
  const { answers } = await c.req.json()
  if (!Array.isArray(answers) || answers.length > 30) {
    return c.json({ error: '回答が正しくありません' }, 400)
  }
  for (const a of answers) {
    if (!Number.isInteger(a.question_id) || JSON.stringify(a.answer ?? '').length > 2000) {
      return c.json({ error: '回答が正しくありません' }, 400)
    }
  }

  const survey = await c.env.DB.prepare(
    'SELECT * FROM surveys WHERE id = ? AND school_id = ? AND (expires_at IS NULL OR expires_at > datetime("now"))'
  ).bind(surveyId, user.school_id || 1).first<any>()
  if (!survey) return c.json({ error: 'アンケートが見つからないか期限切れです' }, 404)
  if (!isTargetMatch(survey, user)) {
    return c.json({ error: 'このアンケートはあなたの対象ではありません' }, 403)
  }

  const questions = (await c.env.DB.prepare(
    'SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY order_num ASC'
  ).bind(surveyId).all<any>()).results
  const byQid = new Map<number, any>()
  for (const a of answers) byQid.set(a.question_id, a.answer)
  const visible = visibleQuestionIndexes(questions, byQid)

  // 必須チェック・選択肢チェック（分岐で隠れている質問は対象外）
  const toStore: { question_id: number; answer: any }[] = []
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]
    if (!visible[i]) continue
    const raw = byQid.get(q.id)
    const required = q.is_required === null || q.is_required === undefined
      ? q.question_type !== 'text' : !!q.is_required
    if (CHOICE_TYPES.includes(q.question_type)) {
      const vals = answerValues(JSON.stringify(raw ?? ''))
      if (!vals.length) {
        if (required) return c.json({ error: `質問${i + 1}に答えてください` }, 400)
        continue
      }
      const opts = questionOptions(q)
      if (vals.some(v => !opts.includes(v))) return c.json({ error: `質問${i + 1}の回答が正しくありません` }, 400)
      if (q.question_type !== 'multiple' && vals.length > 1) {
        return c.json({ error: `質問${i + 1}は1つだけ選んでください` }, 400)
      }
      toStore.push({ question_id: q.id, answer: vals })
    } else if (q.question_type === 'date') {
      const v = String(raw ?? '').trim()
      if (!v) {
        if (required) return c.json({ error: `質問${i + 1}に答えてください` }, 400)
        continue
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) {
        return c.json({ error: `質問${i + 1}の日付が正しくありません` }, 400)
      }
      toStore.push({ question_id: q.id, answer: v })
    } else {
      const v = String(raw ?? '').trim()
      if (!v) {
        if (required) return c.json({ error: `質問${i + 1}に答えてください` }, 400)
        continue
      }
      toStore.push({ question_id: q.id, answer: v })
    }
  }
  if (!toStore.length) return c.json({ error: '回答が正しくありません' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT id FROM survey_answers WHERE survey_id = ? AND user_id = ? LIMIT 1'
  ).bind(surveyId, user.id).first()
  if (existing && !survey.allow_edit) {
    return c.json({ error: '既に回答済みです。再回答はできません。' }, 400)
  }
  if (existing) {
    await c.env.DB.prepare('DELETE FROM survey_answers WHERE survey_id = ? AND user_id = ?')
      .bind(surveyId, user.id).run()
  }
  for (const a of toStore) {
    await c.env.DB.prepare(
      'INSERT INTO survey_answers (survey_id, question_id, user_id, answer) VALUES (?, ?, ?, ?)'
    ).bind(surveyId, a.question_id, user.id, JSON.stringify(a.answer)).run()
  }
  cacheInvalidate('surveys:')
  return c.json({ success: true, edited: !!existing, thanks_message: survey.thanks_message || null })
})

// アンケート結果（作成者・先生・副管理者・管理者のみ。匿名設定では名前を出さない）
surveys.get('/:id/results', async (c) => {
  const user = await getUser(c)
  if (!user) return c.json({ error: 'ログインが必要です' }, 401)
  await ensureSurveyColumns(c.env.DB)
  try {
    const id = parseInt(c.req.param('id'))
    const survey = await c.env.DB.prepare('SELECT * FROM surveys WHERE id = ? AND school_id = ?')
      .bind(id, user.school_id || 1).first<any>()
    if (!survey) return c.json({ error: '見つかりません' }, 404)
    const roles = await getUserRoles(c.env.DB, user.id)
    if (!isStaffRoles(roles) && survey.created_by !== user.id) return c.json({ error: '権限がありません' }, 403)
    const anonymous = !!survey.is_anonymous

    const questions = await c.env.DB.prepare(
      'SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY order_num ASC'
    ).bind(id).all<any>()

    const results: any[] = []
    for (const q of questions.results) {
      const rows = await c.env.DB.prepare(
        'SELECT sa.answer, u.name as user_name, u.id as user_id FROM survey_answers sa JOIN users u ON sa.user_id = u.id AND u.school_id = ? WHERE sa.question_id = ? ORDER BY sa.created_at ASC'
      ).bind(user.school_id || 1, q.id).all<any>()
      if (q.question_type === 'text') {
        const answers = rows.results
          .map((a: any) => ({
            answer: String(parseSurveyAnswer(a.answer) ?? ''),
            user_name: anonymous ? '匿名' : a.user_name,
            user_id: anonymous ? null : a.user_id,
          }))
          .filter((a: any) => a.answer.trim() !== '')
        results.push({ question: q, answers, total: answers.length })
      } else {
        const options = q.question_type === 'date' ? [] : questionOptions(q)
        const byValue = new Map<string, { answer: string; cnt: number; voters: any[] }>()
        for (const o of options) byValue.set(String(o), { answer: String(o), cnt: 0, voters: [] })
        let total = 0
        let scaleSum = 0
        for (const row of rows.results) {
          const vals = answerValues(row.answer)
          if (vals.length) total++
          for (const v of vals) {
            if (!byValue.has(v)) byValue.set(v, { answer: v, cnt: 0, voters: [] })
            const e = byValue.get(v)!
            e.cnt++
            if (q.question_type === 'scale') scaleSum += Number(v) || 0
            if (!anonymous) e.voters.push({ user_name: row.user_name, user_id: row.user_id })
          }
        }
        const answers = [...byValue.values()]
        if (q.question_type === 'date') answers.sort((a, b) => a.answer.localeCompare(b.answer))
        results.push({
          question: q, answers, total,
          average: q.question_type === 'scale' && total ? Math.round((scaleSum / total) * 100) / 100 : null,
        })
      }
    }

    // 個別表示用（Googleフォームの「個別」相当）
    const allRows = await c.env.DB.prepare(
      `SELECT sa.question_id, sa.answer, sa.created_at, u.id as user_id, u.name as user_name,
              u.grade, u.class_num
       FROM survey_answers sa JOIN users u ON sa.user_id = u.id AND u.school_id = ?
       WHERE sa.survey_id = ? ORDER BY sa.created_at ASC, sa.id ASC`
    ).bind(user.school_id || 1, id).all<any>()
    const respondentMap = new Map<number, any>()
    for (const row of allRows.results) {
      if (!respondentMap.has(row.user_id)) {
        respondentMap.set(row.user_id, {
          user_id: anonymous ? null : row.user_id,
          user_name: anonymous ? `回答者${respondentMap.size + 1}` : row.user_name,
          grade: anonymous ? null : row.grade,
          class_num: anonymous ? null : row.class_num,
          submitted_at: row.created_at,
          answers: {},
        })
      }
      respondentMap.get(row.user_id).answers[row.question_id] = parseSurveyAnswer(row.answer)
    }
    const respondentsList = [...respondentMap.values()]

    const totalRespondents = await c.env.DB.prepare(
      'SELECT COUNT(DISTINCT user_id) as cnt FROM survey_answers WHERE survey_id = ?'
    ).bind(id).first<any>()
    const respondents = totalRespondents?.cnt || 0

    const cond = targetUserCondition(survey)
    const targetRow = await c.env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM users WHERE school_id = ? AND (is_active IS NULL OR is_active != 0) AND (${cond.sql})`
    ).bind(user.school_id || 1, ...cond.binds).first<any>().catch(() => null)
    const targetCount = targetRow?.cnt ?? null
    const classRows = await c.env.DB.prepare(
      `SELECT grade, class_num, COUNT(*) as target_cnt,
         SUM(CASE WHEN id IN (SELECT DISTINCT user_id FROM survey_answers WHERE survey_id = ?) THEN 1 ELSE 0 END) as answered_cnt
       FROM users WHERE school_id = ? AND (is_active IS NULL OR is_active != 0) AND (${cond.sql})
         AND grade IS NOT NULL AND class_num IS NOT NULL
       GROUP BY grade, class_num ORDER BY CAST(grade AS INTEGER), CAST(class_num AS INTEGER)`
    ).bind(id, user.school_id || 1, ...cond.binds).all<any>().catch(() => ({ results: [] }))

    return c.json({
      survey,
      results,
      respondents: respondentsList,
      totalRespondents: respondents,
      targetCount,
      responseRate: targetCount ? Math.round((respondents / targetCount) * 1000) / 10 : null,
      unansweredCount: targetCount !== null ? Math.max(0, targetCount - respondents) : null,
      classBreakdown: (classRows.results || []).map((r: any) => ({
        grade: r.grade, class_num: r.class_num,
        target: r.target_cnt, answered: r.answered_cnt || 0,
        rate: r.target_cnt ? Math.round(((r.answered_cnt || 0) / r.target_cnt) * 1000) / 10 : null,
      })),
    })
  } catch (e: any) {
    console.error('[survey-results]', e)
    return c.json({ error: '集計に失敗しました' }, 500)
  }
})

export default surveys
