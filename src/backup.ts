// 学校ごとのバックアップ（取得・自動保存・復元）
//
// - 対象はその学校のデータだけ。利用者の名前・クラス・所属・ロールと
//   パスワードハッシュ（平文は保存していない）を含め、復元すると
//   同じパスワードでログインできる形で保存する。
// - セッションとプッシュ購読は含めない（復元後に再ログイン・再登録してもらう。
//   購読情報をバックアップファイルに広げないため）。
// - 自動バックアップは毎日朝6時（Asia/Tokyo）の診断と合わせて取り、
//   R2の backups/<学校コード>/ 配下に学校ごとに分離して直近7世代を保持する。
//   取得は管理者・副管理者／運営管理者だけがAPI経由ででき、他校からは取得不可。
// - BACKUP_ENCRYPTION_KEY が設定されていれば保存時にAES-GCMで暗号化する。
//   未設定の場合はR2の非公開バケット内に平文JSONで保存されるため、
//   本番では環境変数の設定を推奨する（SECURITY.md参照）。
// - 復元は対象校のデータを置き換える。IDは新規採番して参照を張り替えるため、
//   他校データには一切触れない。実行中の学校管理者本人のアカウントと
//   セッションだけは維持し、復元直後に締め出されないようにする。
import { ensureSchools, invalidateSchoolCache } from './school'
import { cacheInvalidate } from './cache'
import { auditLog } from './security'
import { jstNowParts } from './diagnostics'

export const BACKUP_FORMAT = 'jochu-kokuban-backup'
export const BACKUP_RETENTION = 7
const BACKUP_HOUR_JST = 6
const MAX_RESTORE_ROWS = 300000

type TableSpec = {
  table: string
  // 学校分離のためのWHERE句（? は school_id）
  where: string
  // 参照先テーブル（復元時にIDを張り替える列）
  fk?: Record<string, string>
  // バックアップに含めない列
  strip?: string[]
}

const bySchool = 'school_id = ?'
const byUser = 'user_id IN (SELECT id FROM users WHERE school_id = ?)'
// 復元時の挿入順（親→子）。取得もこの順で行う。
export const BACKUP_TABLES: TableSpec[] = [
  { table: 'users', where: bySchool },
  { table: 'user_roles', where: byUser, fk: { user_id: 'users' } },
  { table: 'admin_settings', where: bySchool },
  { table: 'posts', where: bySchool, fk: { author_id: 'users' } },
  { table: 'message_threads', where: bySchool, fk: { created_by: 'users' } },
  { table: 'messages', where: bySchool, fk: { thread_id: 'message_threads', sender_id: 'users' } },
  { table: 'thread_members', where: 'thread_id IN (SELECT id FROM message_threads WHERE school_id = ?)',
    fk: { thread_id: 'message_threads', user_id: 'users' } },
  { table: 'message_reads', where: 'message_id IN (SELECT id FROM messages WHERE school_id = ?)',
    fk: { message_id: 'messages', user_id: 'users' } },
  { table: 'reactions',
    where: `post_id IN (SELECT id FROM posts WHERE school_id = ?)
      OR message_id IN (SELECT id FROM messages WHERE school_id = ?)`,
    fk: { post_id: 'posts', message_id: 'messages', user_id: 'users' } },
  { table: 'post_reads', where: 'post_id IN (SELECT id FROM posts WHERE school_id = ?)',
    fk: { post_id: 'posts', user_id: 'users' } },
  { table: 'post_claims', where: bySchool, fk: { post_id: 'posts', user_id: 'users' } },
  { table: 'questions', where: bySchool, fk: { asker_id: 'users', target_id: 'users' } },
  { table: 'consultations', where: bySchool, fk: { student_id: 'users', teacher_id: 'users' } },
  { table: 'surveys', where: bySchool, fk: { created_by: 'users', post_id: 'posts' } },
  { table: 'survey_questions', where: 'survey_id IN (SELECT id FROM surveys WHERE school_id = ?)',
    fk: { survey_id: 'surveys' } },
  { table: 'survey_answers', where: 'survey_id IN (SELECT id FROM surveys WHERE school_id = ?)',
    fk: { survey_id: 'surveys', question_id: 'survey_questions', user_id: 'users' } },
  { table: 'pe_checklist_items', where: bySchool, fk: { created_by: 'users' } },
  { table: 'pe_rentals', where: bySchool, fk: { item_id: 'pe_checklist_items', borrower_user_id: 'users' } },
  { table: 'pe_checklist_logs', where: 'item_id IN (SELECT id FROM pe_checklist_items WHERE school_id = ?)',
    fk: { item_id: 'pe_checklist_items', user_id: 'users' } },
  { table: 'files', where: bySchool, fk: { user_id: 'users', post_id: 'posts', message_id: 'messages' } },
  { table: 'notifications', where: bySchool, fk: { user_id: 'users', created_by: 'users' } },
  { table: 'operator_messages', where: bySchool, fk: { sender_user_id: 'users' } },
  { table: 'opinion_box_messages', where: bySchool, fk: { user_id: 'users' } },
  { table: 'notification_settings', where: byUser, fk: { user_id: 'users' }, strip: ['push_subscription'] },
  { table: 'registration_tokens', where: bySchool, fk: { created_by: 'users' } },
  { table: 'profile_edit_permissions', where: bySchool, fk: { user_id: 'users', granted_by: 'users' } },
  { table: 'profile_change_requests', where: bySchool, fk: { user_id: 'users', reviewed_by: 'users' } },
  { table: 'profile_change_logs', where: byUser, fk: { user_id: 'users', changed_by: 'users' } },
  { table: 'audit_logs', where: bySchool, fk: { actor_id: 'users' } },
]

export type SchoolBackup = {
  format: string
  version: number
  exported_at: string
  school: { code: string; name: string; clubs_json?: any; committees_json?: any;
    latitude?: any; longitude?: any; jma_pref_code?: any; jma_area_code?: any }
  counts: Record<string, number>
  tables: Record<string, any[]>
}

async function existingTables(db: any): Promise<Set<string>> {
  const rows = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<any>()
  return new Set((rows.results || []).map((r: any) => r.name))
}

async function tableColumns(db: any, table: string): Promise<string[]> {
  try {
    const rows = await db.prepare(`PRAGMA table_info(${table})`).all<any>()
    return (rows.results || []).map((r: any) => r.name).filter(Boolean)
  } catch { return [] }
}

// その学校のデータをまるごと取得する（他校分はWHEREで必ず除外）
export async function exportSchoolBackup(db: any, schoolId: number): Promise<SchoolBackup> {
  await ensureSchools(db)
  const school = await db.prepare(
    'SELECT id, code, name, clubs_json, committees_json, latitude, longitude, jma_pref_code, jma_area_code FROM schools WHERE id = ?'
  ).bind(schoolId).first<any>()
  if (!school) throw new Error('学校が見つかりません')
  const tables = await existingTables(db)
  const out: Record<string, any[]> = {}
  const counts: Record<string, number> = {}
  for (const spec of BACKUP_TABLES) {
    if (!tables.has(spec.table)) { out[spec.table] = []; counts[spec.table] = 0; continue }
    const binds = (spec.where.match(/\?/g) || []).length
    const rows: any[] = []
    const PAGE = 5000
    for (let offset = 0; ; offset += PAGE) {
      const page = await db.prepare(
        `SELECT * FROM ${spec.table} WHERE ${spec.where} ORDER BY rowid ASC LIMIT ? OFFSET ?`
      ).bind(...Array(binds).fill(schoolId), PAGE, offset).all<any>()
      const results = page.results || []
      for (const row of results) {
        const copy = { ...row }
        for (const col of spec.strip || []) delete copy[col]
        rows.push(copy)
      }
      if (results.length < PAGE) break
    }
    out[spec.table] = rows
    counts[spec.table] = rows.length
  }
  return {
    format: BACKUP_FORMAT,
    version: 1,
    exported_at: new Date().toISOString(),
    school: {
      code: school.code, name: school.name,
      clubs_json: school.clubs_json, committees_json: school.committees_json,
      latitude: school.latitude, longitude: school.longitude,
      jma_pref_code: school.jma_pref_code, jma_area_code: school.jma_area_code,
    },
    counts,
    tables: out,
  }
}

// 利用者一覧CSV（名前・クラス・所属・ロール・パスワードハッシュ）
export function usersCsv(backup: SchoolBackup): string {
  const rolesByUser = new Map<number, string[]>()
  for (const r of backup.tables.user_roles || []) {
    const arr = rolesByUser.get(r.user_id) || []
    arr.push(r.role)
    rolesByUser.set(r.user_id, arr)
  }
  const esc = (v: any) => {
    let s = v === null || v === undefined ? '' : String(v)
    // 表計算ソフトで数式として実行されないよう、先頭の = + - @ 等を無害化する
    if (/^[\t\r ]*[=+\-@|%]/.test(s)) s = "'" + s
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  const header = ['ログインID', 'ユーザー名', '名前', '学年', 'クラス', '番号', '部活動', '委員会',
    '担当教科', '担任', '担任クラス', 'ロール', '有効', 'パスワードハッシュ']
  const lines = [header.join(',')]
  for (const u of backup.tables.users || []) {
    lines.push([
      u.login_id || '', u.username || '', u.name || '', u.grade ?? '', u.class_num ?? '',
      u.number ?? '', u.club || '', u.committee || '', u.subject || '',
      u.is_homeroom ? '担任' : '', u.homeroom_class ?? '',
      (rolesByUser.get(u.id) || [u.role].filter(Boolean)).join('|'),
      (u.is_active === 0 ? '停止中' : '有効'), u.password_hash || '',
    ].map(esc).join(','))
  }
  return '﻿' + lines.join('\r\n') + '\r\n'
}

export function backupFilename(code: string, ext: string, at = new Date()): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(at)
  const get = (t: string) => p.find((x) => x.type === t)?.value || ''
  const stamp = `${get('year')}${get('month')}${get('day')}-${get('hour')}${get('minute')}${get('second')}`
  return `backup-${code}-${stamp}.${ext}`
}

// ---- 保存（R2） ----

let _backupTableReady: Promise<void> | null = null
export function ensureBackupsTable(db: any): Promise<void> {
  if (!db) return Promise.resolve()
  if (!_backupTableReady) {
    _backupTableReady = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS school_backups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        run_date TEXT,
        trigger_type TEXT NOT NULL DEFAULT 'manual',
        r2_key TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        counts_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`).run()
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_school_backups_school ON school_backups(school_id, id DESC)').run().catch(() => {})
      // 自動バックアップは1校1日1回だけ（同時実行・再起動の重複防止）
      await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_school_backups_auto
        ON school_backups(school_id, run_date) WHERE trigger_type = 'auto'`).run().catch(() => {})
    })().catch((e: any) => { _backupTableReady = null; throw e })
  }
  return _backupTableReady
}

async function encryptionKey(): Promise<CryptoKey | null> {
  const secret = process.env.BACKUP_ENCRYPTION_KEY || ''
  if (!secret) return null
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

const b64 = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf as any).toString('base64')

// 保存用に文字列化する（鍵があれば暗号化した封筒JSONにする）
export async function serializeForStorage(backup: SchoolBackup): Promise<string> {
  const plain = JSON.stringify(backup)
  const key = await encryptionKey()
  if (!key) return plain
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain))
  return JSON.stringify({
    format: BACKUP_FORMAT, version: 1, encrypted: true,
    exported_at: backup.exported_at, school: { code: backup.school.code, name: backup.school.name },
    counts: backup.counts, iv: b64(iv), data: b64(cipher),
  })
}

export async function parseStoredBackup(text: string): Promise<SchoolBackup> {
  const parsed = JSON.parse(text)
  if (parsed?.format !== BACKUP_FORMAT) throw new Error('バックアップファイルの形式が正しくありません')
  if (!parsed.encrypted) return parsed as SchoolBackup
  const key = await encryptionKey()
  if (!key) throw new Error('このバックアップは暗号化されています。BACKUP_ENCRYPTION_KEY を設定してください')
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Buffer.from(parsed.iv, 'base64') }, key,
      Buffer.from(parsed.data, 'base64'))
    return JSON.parse(new TextDecoder().decode(plain)) as SchoolBackup
  } catch {
    throw new Error('バックアップの復号に失敗しました（鍵が違う可能性があります）')
  }
}

async function r2GetText(r2: any, key: string): Promise<string | null> {
  const obj = await r2.get(key).catch(() => null)
  if (!obj) return null
  const body = obj.body
  if (typeof body === 'string') return body
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body)
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body && typeof body.transformToString === 'function') return body.transformToString()
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = []
    for await (const chunk of body) chunks.push(Buffer.from(chunk))
    return Buffer.concat(chunks).toString('utf8')
  }
  return null
}

export type StoredBackupMeta = {
  id: number; school_id: number; trigger_type: string; size_bytes: number
  counts: Record<string, number>; created_by: string | null; created_at: string
}

function toMeta(row: any): StoredBackupMeta {
  let counts: any = {}
  try { counts = JSON.parse(row.counts_json || '{}') } catch {}
  return {
    id: row.id, school_id: row.school_id, trigger_type: row.trigger_type,
    size_bytes: row.size_bytes || 0, counts,
    created_by: row.created_by || null, created_at: row.created_at,
  }
}

export async function listStoredBackups(db: any, schoolId: number): Promise<StoredBackupMeta[]> {
  await ensureBackupsTable(db)
  const rows = await db.prepare(
    'SELECT * FROM school_backups WHERE school_id = ? ORDER BY id DESC LIMIT 30'
  ).bind(schoolId).all<any>().catch(() => ({ results: [] }))
  return (rows.results || []).map(toMeta)
}

// バックアップを取ってR2へ保存し、直近 BACKUP_RETENTION 世代だけ残す
export async function createStoredBackup(
  db: any, r2: any, schoolId: number,
  opts: { trigger: 'auto' | 'manual'; createdBy?: string; runDate?: string },
): Promise<StoredBackupMeta | null> {
  if (!db || !r2) return null
  await ensureBackupsTable(db)
  const backup = await exportSchoolBackup(db, schoolId)
  const text = await serializeForStorage(backup)
  const bytes = new TextEncoder().encode(text)
  const key = `backups/${backup.school.code}/${backupFilename(backup.school.code, 'json')}`
  await r2.put(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { httpMetadata: { contentType: 'application/json' } })
  let insertedId = 0
  try {
    const res = await db.prepare(
      `INSERT INTO school_backups (school_id, run_date, trigger_type, r2_key, size_bytes, counts_json, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(schoolId, opts.runDate || null, opts.trigger, key, bytes.byteLength,
      JSON.stringify(backup.counts), opts.createdBy || null).run()
    insertedId = res.meta?.last_row_id || 0
  } catch (e: any) {
    // 自動バックアップの同日重複は正常系。保存した実体も消して孤児化を防ぐ
    await r2.delete(key).catch(() => {})
    if (opts.trigger === 'auto' && /unique|constraint/i.test(String(e?.message || e))) return null
    throw e
  }
  // 古い世代を削除（実体＋記録）
  const old = await db.prepare(
    'SELECT id, r2_key FROM school_backups WHERE school_id = ? ORDER BY id DESC LIMIT 100 OFFSET ?'
  ).bind(schoolId, BACKUP_RETENTION).all<any>().catch(() => ({ results: [] }))
  for (const row of old.results || []) {
    await r2.delete(row.r2_key).catch(() => {})
    await db.prepare('DELETE FROM school_backups WHERE id = ? AND school_id = ?')
      .bind(row.id, schoolId).run().catch(() => {})
  }
  const row = await db.prepare('SELECT * FROM school_backups WHERE id = ? AND school_id = ?')
    .bind(insertedId, schoolId).first<any>().catch(() => null)
  return row ? toMeta(row) : null
}

// 保存済みバックアップの中身を取得する（学校一致を必須とし、他校分は返さない）
export async function loadStoredBackup(
  db: any, r2: any, schoolId: number, backupId: number,
): Promise<{ meta: StoredBackupMeta; backup: SchoolBackup } | null> {
  await ensureBackupsTable(db)
  const row = await db.prepare('SELECT * FROM school_backups WHERE id = ? AND school_id = ?')
    .bind(backupId, schoolId).first<any>().catch(() => null)
  if (!row || !r2) return null
  const text = await r2GetText(r2, row.r2_key)
  if (text === null) return null
  return { meta: toMeta(row), backup: await parseStoredBackup(text) }
}

export async function deleteStoredBackup(db: any, r2: any, schoolId: number, backupId: number): Promise<boolean> {
  await ensureBackupsTable(db)
  const row = await db.prepare('SELECT * FROM school_backups WHERE id = ? AND school_id = ?')
    .bind(backupId, schoolId).first<any>().catch(() => null)
  if (!row) return false
  if (r2) await r2.delete(row.r2_key).catch(() => {})
  await db.prepare('DELETE FROM school_backups WHERE id = ? AND school_id = ?').bind(backupId, schoolId).run()
  return true
}

// ---- 復元 ----

export function validateBackup(backup: any, expectedCode: string): string | null {
  if (!backup || backup.format !== BACKUP_FORMAT) return 'バックアップファイルの形式が正しくありません'
  if (!backup.school || String(backup.school.code || '').toLowerCase() !== expectedCode.toLowerCase()) {
    return 'このバックアップは別の学校のものです（学校コードが一致しません）'
  }
  if (!backup.tables || typeof backup.tables !== 'object') return 'バックアップにデータが含まれていません'
  let total = 0
  for (const spec of BACKUP_TABLES) {
    const rows = backup.tables[spec.table]
    if (rows !== undefined && !Array.isArray(rows)) return `バックアップの ${spec.table} が正しくありません`
    total += rows?.length || 0
  }
  if (total > MAX_RESTORE_ROWS) return 'バックアップの件数が多すぎます'
  const users = backup.tables.users || []
  for (const u of users) {
    if (!u || typeof u.username !== 'string' || !u.username || typeof u.password_hash !== 'string' || !u.password_hash) {
      return 'バックアップのユーザー情報が正しくありません'
    }
  }
  return null
}

// 対象校の現行データを消す（schools行と保存済みバックアップ記録は残す。
// preserveUserId のユーザーとそのセッションだけは残し、復元実行者が締め出されないようにする）
async function wipeSchoolData(db: any, schoolId: number, preserveUserId?: number): Promise<void> {
  const tables = await existingTables(db)
  const keep = preserveUserId || 0
  // 子→親の順に消す（BACKUP_TABLES の逆順）。users は最後に、実行者以外を消す
  for (const spec of [...BACKUP_TABLES].reverse()) {
    if (!tables.has(spec.table)) continue
    if (spec.table === 'users') continue
    if (spec.table === 'user_roles' && keep) {
      await db.prepare('DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE school_id = ?) AND user_id != ?')
        .bind(schoolId, keep).run()
      continue
    }
    const binds = (spec.where.match(/\?/g) || []).length
    await db.prepare(`DELETE FROM ${spec.table} WHERE ${spec.where}`)
      .bind(...Array(binds).fill(schoolId)).run()
  }
  if (tables.has('sessions')) {
    await db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE school_id = ?) AND user_id != ?')
      .bind(schoolId, keep).run()
  }
  if (tables.has('users')) {
    await db.prepare('DELETE FROM users WHERE school_id = ? AND id != ?').bind(schoolId, keep).run()
  }
}

export type RestoreResult = { counts: Record<string, number>; total_rows: number }

// バックアップで対象校のデータを置き換える。他校データには触れない。
export async function restoreSchoolBackup(
  db: any, schoolId: number, backup: SchoolBackup,
  opts: { preserveUserId?: number; preserveUsername?: string } = {},
): Promise<RestoreResult> {
  await ensureSchools(db)
  const school = await db.prepare('SELECT id, code, name, status FROM schools WHERE id = ?')
    .bind(schoolId).first<any>()
  if (!school) throw new Error('学校が見つかりません')
  if (school.status === 'deleting') throw new Error('この学校はデータ削除中のため復元できません')
  const err = validateBackup(backup, school.code)
  if (err) throw new Error(err)

  const tables = await existingTables(db)
  const columnsCache = new Map<string, string[]>()
  const columnsOf = async (table: string) => {
    if (!columnsCache.has(table)) columnsCache.set(table, await tableColumns(db, table))
    return columnsCache.get(table)!
  }

  await wipeSchoolData(db, schoolId, opts.preserveUserId)

  // 旧ID→新ID の対応表（テーブルごと）
  const idMap = new Map<string, Map<number, number>>()
  const mapOf = (table: string) => {
    if (!idMap.has(table)) idMap.set(table, new Map())
    return idMap.get(table)!
  }
  const counts: Record<string, number> = {}
  let total = 0

  for (const spec of BACKUP_TABLES) {
    const rows: any[] = backup.tables[spec.table] || []
    counts[spec.table] = 0
    if (!tables.has(spec.table) || !rows.length) continue
    const columns = await columnsOf(spec.table)
    for (const raw of rows) {
      const row: any = { ...raw }
      const oldId = typeof row.id === 'number' ? row.id : null
      // 実行者本人のアカウントは既存行を更新して維持する（セッションを切らない）
      if (spec.table === 'users' && opts.preserveUserId &&
          (row.username === opts.preserveUsername || row.login_id === opts.preserveUsername)) {
        const cols = columns.filter((c) => c !== 'id' && c !== 'school_id' && row[c] !== undefined)
        if (cols.length) {
          await db.prepare(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND school_id = ?`)
            .bind(...cols.map((c) => row[c] ?? null), opts.preserveUserId, schoolId).run()
        }
        // ロールはバックアップ側で付け直す
        await db.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(opts.preserveUserId).run().catch(() => {})
        if (oldId !== null) mapOf('users').set(oldId, opts.preserveUserId)
        counts[spec.table]++
        total++
        continue
      }
      delete row.id
      if (columns.includes('school_id')) row.school_id = schoolId
      for (const [col, parent] of Object.entries(spec.fk || {})) {
        if (row[col] === null || row[col] === undefined) continue
        const mapped = mapOf(parent).get(row[col])
        // 参照先がバックアップ内に無い行は、他校や削除済みを指す可能性があるため
        // 参照を外す（NOT NULL列の場合はその行自体を入れない）
        row[col] = mapped ?? null
      }
      const cols = columns.filter((c) => c !== 'id' && row[c] !== undefined)
      if (!cols.length) continue
      try {
        const res = await db.prepare(
          `INSERT INTO ${spec.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
        ).bind(...cols.map((c) => row[c] ?? null)).run()
        if (oldId !== null && res.meta?.last_row_id) mapOf(spec.table).set(oldId, res.meta.last_row_id)
        counts[spec.table]++
        total++
      } catch (e: any) {
        // 一意制約等で入らない行は飛ばす（重複ロール・既読など）
        if (!/unique|constraint/i.test(String(e?.message || e))) throw e
      }
    }
  }

  // 学校設定（部活・委員会・天気座標）もバックアップ時点へ戻す
  const s = backup.school
  await db.prepare(
    `UPDATE schools SET clubs_json = COALESCE(?, clubs_json), committees_json = COALESCE(?, committees_json),
       latitude = ?, longitude = ?, jma_pref_code = COALESCE(?, jma_pref_code),
       jma_area_code = COALESCE(?, jma_area_code), updated_at = datetime('now')
     WHERE id = ?`
  ).bind(s.clubs_json ?? null, s.committees_json ?? null, s.latitude ?? null, s.longitude ?? null,
    s.jma_pref_code ?? null, s.jma_area_code ?? null, schoolId).run().catch(() => {})

  invalidateSchoolCache()
  cacheInvalidate('auth:')
  cacheInvalidate('posts:')
  cacheInvalidate('roles:')
  cacheInvalidate('notif')
  return { counts, total_rows: total }
}

// ---- 自動バックアップ（毎日朝6時、診断と合わせて） ----

let _lastAutoCheckAt = 0
let _autoRunning: Promise<any> | null = null

export async function runDailyBackups(db: any, r2: any): Promise<{ done: string[]; failed: string[] }> {
  const done: string[] = []
  const failed: string[] = []
  if (!db || !r2) return { done, failed }
  await ensureSchools(db)
  await ensureBackupsTable(db)
  const { date } = jstNowParts()
  const schools = await db.prepare(
    "SELECT id, code, name FROM schools WHERE status != 'deleting' ORDER BY id ASC"
  ).all<any>().catch(() => ({ results: [] }))
  for (const school of schools.results || []) {
    const already = await db.prepare(
      "SELECT id FROM school_backups WHERE school_id = ? AND run_date = ? AND trigger_type = 'auto' LIMIT 1"
    ).bind(school.id, date).first<any>().catch(() => null)
    if (already) continue
    try {
      const meta = await createStoredBackup(db, r2, school.id,
        { trigger: 'auto', createdBy: 'システム（自動）', runDate: date })
      if (meta) {
        done.push(school.code)
        await auditLog(db, null, 'backup_auto', `school:${school.id}`,
          `自動バックアップを作成しました（ユーザー${meta.counts.users || 0}人）`,
          { actorName: 'システム（自動）', schoolId: school.id })
      }
    } catch (e) {
      failed.push(school.code)
      console.error('[backup] auto backup failed', school.code, e)
    }
  }
  if (done.length || failed.length) {
    try {
      await db.prepare(`CREATE TABLE IF NOT EXISTS ops_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operator_id INTEGER, operator_name TEXT, action TEXT NOT NULL, detail TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`).run()
      await db.prepare('INSERT INTO ops_audit_logs (operator_id, operator_name, action, detail) VALUES (NULL, ?, ?, ?)')
        .bind('システム（自動）', failed.length ? 'backup_auto_alert' : 'backup_auto',
          `自動バックアップ: 成功${done.length}校${done.length ? '（' + done.join(', ') + '）' : ''}` +
          (failed.length ? ` / 失敗${failed.length}校（${failed.join(', ')}）` : '')).run()
    } catch {}
  }
  return { done, failed }
}

// 朝6時（JST）を過ぎていたら自動バックアップする。応答は止めない。確認は10分に1回まで。
export function maybeRunDailyBackups(db: any, r2: any): void {
  if (!db || !r2 || _autoRunning) return
  const now = Date.now()
  if (now - _lastAutoCheckAt < 10 * 60 * 1000) return
  _lastAutoCheckAt = now
  const { hour } = jstNowParts()
  if (hour < BACKUP_HOUR_JST) return
  _autoRunning = runDailyBackups(db, r2)
    .catch((e) => console.error('[backup] daily run failed', e))
    .finally(() => { _autoRunning = null })
}
