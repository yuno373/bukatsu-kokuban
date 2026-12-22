// D1 HTTP API クライアント — Render から Cloudflare D1 に接続
import { createRequire } from 'module'
const CF_API_BASE = 'https://api.cloudflare.com/client/v4'

function getConfig() {
  // 環境変数の前後空白・改行はRESTでは通ってもGraphQLのaccountTag照合で弾かれるため除去する
  const accountId = process.env.CF_ACCOUNT_ID?.trim()
  const dbId = process.env.CF_D1_DATABASE_ID?.trim()
  const apiToken = process.env.CF_API_TOKEN?.trim()
  if (!accountId || !dbId || !apiToken) {
    throw new Error('環境変数 CF_ACCOUNT_ID, CF_D1_DATABASE_ID, CF_API_TOKEN が必要です')
  }
  return { accountId, dbId, apiToken }
}

class D1Statement {
  private sql: string
  private params: any[]
  constructor(sql: string) { this.sql = sql; this.params = [] }
  bind(...args: any[]) { this.params = args.map(p => p === undefined ? null : p); return this }
  async all<T = any>(): Promise<{ results: T[] }> {
    const res: any = await query(this.sql, this.params)
    return { results: res?.results || [] }
  }
  async first<T = any>(): Promise<T | null> {
    const res: any = await query(this.sql, this.params)
    return res?.results?.[0] || null
  }
  async run(): Promise<{ success: boolean; meta: { last_row_id: number; changes: number } }> {
    const res: any = await query(this.sql, this.params)
    const meta = res?.meta || {}
    return { success: true, meta: { last_row_id: meta.last_row_id || 0, changes: meta.changes || 0 } }
  }
}

export const D1_LIMIT_MESSAGE = '本日の利用上限に達しました。明日朝9時以降に復旧します'
let _limitCooldownUntil = 0
export function isD1LimitError(e: any): boolean {
  return e?.code === 'd1_limit' || /d1.*(limit|quota|exceeded)|exceeded.*(limit|quota|rows)|too many.*(rows|requests)|rows read.*limit/i.test(String(e?.message || e || ''))
}
function limitError(): any {
  const err: any = new Error(D1_LIMIT_MESSAGE)
  err.code = 'd1_limit'
  err.status = 503
  return err
}

// --- D1使用量の自前集計 ---
// GraphQL AnalyticsはトークンにAccount Analytics権限が無いと403になる。
// その場合でも数値が出るよう、D1クエリ応答metaのrows_read/rows_written
// （公式APIが返す実測値）を積算し、d1_usage_dailyへ定期保存する。
type UsagePending = { date: string; read: number; written: number; queries: number }
let _pending: UsagePending = { date: utcDate(), read: 0, written: 0, queries: 0 }
let _lastFlush = Date.now()
let _flushing = false
let _flushExec: ((sql: string, params: any[]) => Promise<void>) | null = null
function utcDate() { return new Date().toISOString().slice(0, 10) }
export function recordD1Usage(read: number, written: number) {
  const today = utcDate()
  if (_pending.date !== today) { void flushD1Usage(); }
  if (_pending.date !== today) _pending = { date: today, read: 0, written: 0, queries: 0 }
  _pending.read += read || 0; _pending.written += written || 0; _pending.queries += 1
  if (Date.now() - _lastFlush > 60_000 || _pending.queries >= 200) void flushD1Usage()
}
export function pendingD1Usage(): UsagePending { return { ..._pending } }
export async function flushD1Usage(): Promise<void> {
  if (_flushing || !_flushExec || _pending.queries === 0) return
  _flushing = true
  const snap = { ..._pending }
  _pending = { date: utcDate(), read: 0, written: 0, queries: 0 }
  _lastFlush = Date.now()
  try {
    await _flushExec(`CREATE TABLE IF NOT EXISTS d1_usage_daily (
      date TEXT PRIMARY KEY, rows_read INTEGER NOT NULL DEFAULT 0,
      rows_written INTEGER NOT NULL DEFAULT 0, queries INTEGER NOT NULL DEFAULT 0)`, [])
    await _flushExec(`INSERT INTO d1_usage_daily (date, rows_read, rows_written, queries) VALUES (?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET rows_read = rows_read + excluded.rows_read,
        rows_written = rows_written + excluded.rows_written, queries = queries + excluded.queries`,
      [snap.date, snap.read, snap.written, snap.queries])
  } catch {
    // 保存失敗分は戻して次回に再試行（上限到達時など）
    if (_pending.date === snap.date) { _pending.read += snap.read; _pending.written += snap.written; _pending.queries += snap.queries }
  } finally { _flushing = false }
}

// 読み取り専用クエリだけ自動再試行する（書き込みの再試行は二重実行になるため）
function isReadOnlySql(sql: string): boolean {
  const head = sql.trimStart().slice(0, 16).toUpperCase()
  return head.startsWith('SELECT') || head.startsWith('PRAGMA') || head.startsWith('WITH')
}

async function query(sql: string, params: any[], countUsage = true) {
  // 上限到達後はしばらくD1を叩かず即返す（再試行の嵐で悪化させない）
  if (Date.now() < _limitCooldownUntil) throw limitError()
  const { accountId, dbId, apiToken } = getConfig()
  const url = `${CF_API_BASE}/accounts/${accountId}/d1/database/${dbId}/query`
  const body: any = { sql }
  if (params.length > 0) body.params = params

  // タイムアウトなしだとCloudflare側が詰まったときに無期限に待ち、
  // 「読み込み中のまま」になる。10秒で打ち切り、読み取りだけ1回再試行する。
  let resp: Response
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    })
  } catch (e: any) {
    if (!isReadOnlySql(sql)) throw e
    resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    })
  }
  if (resp.status >= 500 && isReadOnlySql(sql)) {
    // 一時的な5xxは読み取りだけ1回再試行（本文は捨てる）
    await resp.text().catch(() => '')
    resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    })
  }
  if (!resp.ok) {
    const err = await resp.text()
    if (resp.status === 429 || isD1LimitError(new Error(err))) {
      _limitCooldownUntil = Date.now() + 10 * 60 * 1000
      throw limitError()
    }
    throw new Error(`D1 API error: ${resp.status} ${err}`)
  }
  const data = await resp.json() as any
  if (!data.success) {
    const errs = data.errors?.map((e: any) => e.message).join(', ') || 'unknown error'
    if (isD1LimitError(new Error(errs))) {
      _limitCooldownUntil = Date.now() + 10 * 60 * 1000
      throw limitError()
    }
    throw new Error(`D1 query failed: ${errs}`)
  }
  if (countUsage) {
    let r = 0, w = 0
    for (const item of data.result || []) { r += item?.meta?.rows_read || 0; w += item?.meta?.rows_written || 0 }
    recordD1Usage(r, w)
  }
  const result = data.result?.[0]
  // 複数文バッチでは途中文のエラーも拾う（先頭だけ見ると失敗を見逃す）
  const stmtError = (data.result || []).find((r: any) => r?.error)?.error
  if (stmtError) {
    if (isD1LimitError(new Error(stmtError))) {
      _limitCooldownUntil = Date.now() + 10 * 60 * 1000
      throw limitError()
    }
    throw new Error(`D1 query error: ${stmtError}`)
  }
  return result
}

export function createD1Client() {
  _flushExec = async (sql, params) => { await query(sql, params, false) }
  // ローカル検証用: LOCAL_DB_PATH があればSQLiteファイルを使う（本番では未設定）
  if (process.env.LOCAL_DB_PATH) return createLocalClient(process.env.LOCAL_DB_PATH)
  return {
    prepare(sql: string) { return new D1Statement(sql) },
    async exec(sql: string) { await query(sql, []) },
    // 複数文を1リクエストで送る。D1はバッチを1トランザクションとして実行し、
    // 途中失敗時は全体がロールバックされる。PRAGMA defer_foreign_keys のような
    // トランザクション内だけ効く設定も、同じリクエスト内なら有効。
    // （単発クエリを分けて送ると接続が分かれ、PRAGMA foreign_keys=OFF 等は効かない）
    async batch(statements: string[]) { await query(statements.join(';\n'), []) }
  }
}

// node:sqlite をD1互換インターフェースで包む（開発・テスト専用）
function createLocalClient(path: string) {
  const req = createRequire(import.meta.url)
  const { DatabaseSync } = req('node:sqlite')
  const sqlite = new DatabaseSync(path)
  _flushExec = async (sql, params) => { sqlite.prepare(sql).run(...params) }
  sqlite.exec('PRAGMA journal_mode=WAL')
  // 本番D1はFK強制が常時ONで無効化できない。ローカルも合わせて再現性を上げる
  sqlite.exec('PRAGMA foreign_keys=ON')
  class LocalStatement {
    private sql: string
    private params: any[] = []
    constructor(sql: string) {
      // D1では通る二重引用符の文字列リテラル（datetime("now")等）をローカルSQLite向けに変換
      this.sql = sql.replace(/"([a-z_]+)"/g, "'$1'")
    }
    bind(...args: any[]) { this.params = args.map(p => p === undefined ? null : (typeof p === 'boolean' ? (p ? 1 : 0) : p)); return this }
    async all<T = any>(): Promise<{ results: T[] }> {
      const rows = sqlite.prepare(this.sql).all(...this.params)
      recordD1Usage(rows.length, 0)
      return { results: rows }
    }
    async first<T = any>(): Promise<T | null> {
      const row = sqlite.prepare(this.sql).get(...this.params)
      recordD1Usage(row ? 1 : 0, 0)
      return row || null
    }
    async run(): Promise<{ success: boolean; meta: { last_row_id: number; changes: number } }> {
      const info = sqlite.prepare(this.sql).run(...this.params)
      recordD1Usage(0, Number(info.changes) || 0)
      return { success: true, meta: { last_row_id: Number(info.lastInsertRowid), changes: Number(info.changes) } }
    }
  }
  return {
    prepare(sql: string) { return new LocalStatement(sql) },
    async exec(sql: string) { sqlite.exec(sql) },
    // D1バッチ相当: 1トランザクションで実行し、失敗時は全体を戻す
    async batch(statements: string[]) {
      sqlite.exec('BEGIN')
      try {
        for (const sql of statements) sqlite.exec(sql)
        sqlite.exec('COMMIT')
      } catch (e) {
        try { sqlite.exec('ROLLBACK') } catch {}
        throw e
      }
    }
  }
}
