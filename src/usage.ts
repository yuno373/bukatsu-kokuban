// D1 / R2 使用量の取得（運営画面専用）。
//
// 取得タイミングは運営画面で「使用量」タブを開いた時と更新ボタン押下時だけ。
// 常時ポーリングはしない（D1読み取り・R2操作を増やさないため）。
//
// D1:
//  - DBサイズ・テーブル数は Cloudflare REST API（GET /d1/database/:id）の実測値
//  - 今日（UTC）の行読み取り/書き込みは GraphQL Analytics API
//    （d1AnalyticsAdaptiveGroups）。無料枠はアカウント全体にかかるため、
//    このDB分とアカウント全体の両方を取る。トークンに Account Analytics の
//    権限が無い場合は取得できず、その旨を正直に返す（推測値は出さない）。
//  - Analyticsが取れない場合は代わりにテーブル行数の実測値を返す。
// R2:
//  - バケット内オブジェクトを一覧して合計サイズ・件数を実測する。
//    学校別内訳は files / school_backups テーブルの記録（サイズ列）から集計する。
//    一覧の合計と記録の合計がずれる場合は、その差も「記録外」として見せる。

import { flushD1Usage, pendingD1Usage } from './d1-client'

export const D1_LIMITS = {
  rows_read_per_day: 5_000_000,
  rows_written_per_day: 100_000,
  db_size_bytes: 500 * 1024 * 1024, // 無料枠は1DBあたり500MB
}
export const R2_LIMIT_BYTES = 10 * 1024 * 1024 * 1024 // 無料枠10GB

function pct(value: number | null, limit: number): number | null {
  if (value === null || !Number.isFinite(value)) return null
  return Math.round((value / limit) * 1000) / 10
}

async function fetchJson(url: string, token: string, init?: any): Promise<any> {
  const resp = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
  })
  const data = await resp.json().catch(() => null)
  if (!resp.ok) {
    const detail = data?.errors?.map((e: any) => e?.message).filter(Boolean).join('; ')
      || (typeof data?.message === 'string' ? data.message : '')
    const err: any = new Error(`HTTP ${resp.status}${detail ? `: ${detail}` : ''}`)
    err.status = resp.status
    err.graphqlErrors = data?.errors || null
    throw err
  }
  return data
}

// GraphQL/HTTPエラーの種類を判定する（トークン値は含めない）
export function classifyAnalyticsError(e: any): { kind: string; label: string; detail: string } {
  const msgs: string[] = []
  if (Array.isArray(e?.graphqlErrors)) for (const g of e.graphqlErrors) if (g?.message) msgs.push(String(g.message))
  if (e?.message && !msgs.some((m) => String(e.message).includes(m))) msgs.push(String(e.message))
  const detail = msgs.join('; ').slice(0, 500)
  const lower = detail.toLowerCase()
  if (e?.status === 401 || e?.status === 403
    || /permission|unauthorized|forbidden|not authorized|authentication|invalid api token|does not have access/.test(lower)) {
    return { kind: 'permission', label: '権限不足（APIトークンに Account Analytics の読み取り権限が必要です）', detail }
  }
  if (/cannot query field|unknown argument|unknown field|variable|syntax|parse|validation|doesn't exist|does not exist|invalid.*filter|expected type/.test(lower)) {
    return { kind: 'query', label: 'クエリ形式エラー（取得クエリの形式が合っていません）', detail }
  }
  if (/timeout|timed out|abort|fetch failed|network|econn|enotfound/.test(lower)) {
    return { kind: 'network', label: '通信エラー（Cloudflare APIに接続できませんでした）', detail }
  }
  return { kind: 'other', label: 'その他のエラー', detail }
}

async function d1Usage(db: any): Promise<any> {
  const out: any = {
    available: false,
    size_bytes: null, size_limit_bytes: D1_LIMITS.db_size_bytes, size_percent: null,
    num_tables: null,
    today_utc: new Date().toISOString().slice(0, 10),
    rows_read_today: null, rows_read_limit: D1_LIMITS.rows_read_per_day, rows_read_percent: null,
    rows_written_today: null, rows_written_limit: D1_LIMITS.rows_written_per_day, rows_written_percent: null,
    account_rows_read_today: null, account_rows_written_today: null,
    read_queries_today: null, write_queries_today: null,
    analytics_available: false,
    table_counts: null,
    notes: [] as string[],
  }

  const accountId = process.env.CF_ACCOUNT_ID?.trim()
  const dbId = process.env.CF_D1_DATABASE_ID?.trim()
  const token = process.env.CF_API_TOKEN?.trim()

  if (!accountId || !dbId || !token) {
    // ローカル検証環境: SQLiteファイルの実測値だけ返す
    try {
      const pageCount = await db.prepare('PRAGMA page_count').first<any>()
      const pageSize = await db.prepare('PRAGMA page_size').first<any>()
      const pc = Number(Object.values(pageCount || {})[0] || 0)
      const ps = Number(Object.values(pageSize || {})[0] || 0)
      if (pc && ps) {
        out.size_bytes = pc * ps
        out.size_percent = pct(out.size_bytes, out.size_limit_bytes)
        out.available = true
      }
    } catch {}
    out.notes.push('Cloudflare APIの環境変数が無いため、行読み取り/書き込みはこのアプリ自身の集計です')
    const self = await selfCount(db, out.today_utc).catch(() => null)
    if (self) {
      out.rows_read_today = self.read; out.rows_written_today = self.written
      out.read_queries_today = self.queries
      out.rows_read_percent = pct(self.read, out.rows_read_limit)
      out.rows_written_percent = pct(self.written, out.rows_written_limit)
      out.usage_source = 'self_count'; out.available = true
    }
    out.table_counts = await tableCounts(db).catch(() => null)
    return out
  }

  // DBサイズ・テーブル数（REST API）
  try {
    const info = await fetchJson(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}`, token)
    const r = info?.result || {}
    if (typeof r.file_size === 'number') {
      out.size_bytes = r.file_size
      out.size_percent = pct(r.file_size, out.size_limit_bytes)
      out.available = true
    }
    if (typeof r.num_tables === 'number') out.num_tables = r.num_tables
  } catch (e: any) {
    console.error(`[usage] D1サイズ取得失敗 detail=${String(e?.message || e).slice(0, 500)}`)
    out.notes.push('データベースサイズを取得できませんでした')
  }

  // 今日（UTC）の行読み取り/書き込み（GraphQL Analytics）
  // 無料枠のリセットはUTC深夜（日本時間 朝9時）なので、UTC日付で集計する
  try {
    const today = out.today_utc
    const query = `query($accountTag: string!, $databaseId: string, $date: Date) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        db: d1AnalyticsAdaptiveGroups(limit: 10, filter: { date_geq: $date, date_leq: $date, databaseId: $databaseId }) {
          sum { readQueries writeQueries rowsRead rowsWritten }
        }
        account: d1AnalyticsAdaptiveGroups(limit: 10, filter: { date_geq: $date, date_leq: $date }) {
          sum { rowsRead rowsWritten }
        }
      } }
    }`
    const attempt = async (accountTag: string) => {
      const data = await fetchJson('https://api.cloudflare.com/client/v4/graphql', token, {
        method: 'POST',
        body: JSON.stringify({ query, variables: { accountTag, databaseId: dbId, date: today } }),
      })
      if (data?.errors?.length) {
        const err: any = new Error(data.errors.map((e: any) => e?.message).filter(Boolean).join('; ') || 'GraphQL error')
        err.graphqlErrors = data.errors
        throw err
      }
      return data?.data?.viewer?.accounts?.[0]
    }
    let acct: any
    try {
      acct = await attempt(accountId)
    } catch (e: any) {
      // CF_ACCOUNT_IDとトークンの許可アカウントがずれている場合に備え、
      // トークンで見えるアカウント一覧から別のaccountTagでも試す
      if (classifyAnalyticsError(e).kind !== 'permission') throw e
      let recovered: any = null
      try {
        const list = await fetchJson('https://api.cloudflare.com/client/v4/accounts?per_page=50', token)
        for (const a of list?.result || []) {
          if (!a?.id || a.id === accountId) continue
          try { recovered = await attempt(a.id); if (recovered) break } catch {}
        }
      } catch {}
      if (!recovered) throw e
      console.error('[usage] CF_ACCOUNT_IDと異なるaccountTagでAnalytics取得成功（環境変数の確認推奨）')
      acct = recovered
    }
    const sumGroups = (groups: any) => {
      if (!Array.isArray(groups) || !groups.length) return null
      const total: any = {}
      for (const g of groups) for (const [k, v] of Object.entries(g?.sum || {})) {
        if (typeof v === 'number') total[k] = (total[k] || 0) + v
      }
      return Object.keys(total).length ? total : null
    }
    const dbSum = sumGroups(acct?.db)
    const acctSum = sumGroups(acct?.account)
    if (dbSum) {
      out.rows_read_today = dbSum.rowsRead ?? null
      out.rows_written_today = dbSum.rowsWritten ?? null
      out.read_queries_today = dbSum.readQueries ?? null
      out.write_queries_today = dbSum.writeQueries ?? null
      out.analytics_available = true
      out.available = true
      out.usage_source = 'cloudflare_analytics'
    }
    if (acctSum) {
      out.account_rows_read_today = acctSum.rowsRead ?? null
      out.account_rows_written_today = acctSum.rowsWritten ?? null
    }
    out.rows_read_percent = pct(out.account_rows_read_today ?? out.rows_read_today, out.rows_read_limit)
    out.rows_written_percent = pct(out.account_rows_written_today ?? out.rows_written_today, out.rows_written_limit)
    if (!dbSum && !acctSum) {
      out.notes.push('今日の行読み取り/書き込みはまだ集計されていません（Analyticsは反映に時間がかかります）')
    }
  } catch (e: any) {
    const c = classifyAnalyticsError(e)
    console.error(`[usage] D1 Analytics取得失敗 kind=${c.kind} detail=${c.detail}`)
    out.analytics_error_kind = c.kind
    out.notes.push(`Cloudflare公式集計を取得できませんでした（${c.label}）。下の数値はこのアプリ自身の集計です`)
  }

  // 公式集計が取れない場合は自前集計（D1応答metaの実測積算）を出す
  if (!out.analytics_available) {
    const self = await selfCount(db, out.today_utc).catch(() => null)
    if (self) {
      out.rows_read_today = self.read
      out.rows_written_today = self.written
      out.read_queries_today = self.queries
      out.rows_read_percent = pct(self.read, out.rows_read_limit)
      out.rows_written_percent = pct(self.written, out.rows_written_limit)
      out.usage_source = 'self_count'
      out.available = true
    }
  }

  if (!out.analytics_available) {
    out.table_counts = await tableCounts(db).catch(() => null)
  }
  return out
}

// 自前集計: d1_usage_daily保存分＋未保存分（flushしてから読む）
async function selfCount(db: any, today: string): Promise<{ read: number; written: number; queries: number } | null> {
  await flushD1Usage().catch(() => {})
  let read = 0, written = 0, queries = 0, found = false
  try {
    const row = await db.prepare('SELECT rows_read, rows_written, queries FROM d1_usage_daily WHERE date = ?').bind(today).first<any>()
    if (row) { read += row.rows_read || 0; written += row.rows_written || 0; queries += row.queries || 0; found = true }
  } catch {}
  const pend = pendingD1Usage()
  if (pend.date === today && pend.queries > 0) { read += pend.read; written += pend.written; queries += pend.queries; found = true }
  return found ? { read, written, queries } : { read: 0, written: 0, queries: 0 }
}

// Analyticsが取れない場合の代替: 主要テーブルの行数（実測）。
// COUNT(*)は行を読むため、運営画面を開いた時だけ・主要テーブルだけに絞る。
async function tableCounts(db: any): Promise<{ table: string; rows: number }[] | null> {
  const tables = ['users', 'posts', 'messages', 'message_threads', 'notifications',
    'questions', 'consultations', 'surveys', 'files', 'audit_logs', 'sessions']
  const existing = new Set<string>()
  try {
    const rows = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all<any>()
    for (const r of rows.results || []) existing.add(r.name)
  } catch { return null }
  const targets = tables.filter((t) => existing.has(t))
  if (!targets.length) return null
  const sql = 'SELECT ' + targets.map((t) => `(SELECT COUNT(*) FROM ${t}) as ${t}`).join(', ')
  const row = await db.prepare(sql).first<any>().catch(() => null)
  if (!row) return null
  return targets.map((t) => ({ table: t, rows: row[t] || 0 }))
    .sort((a, b) => b.rows - a.rows)
}

async function r2Usage(db: any, r2: any): Promise<any> {
  const out: any = {
    available: false,
    bucket: process.env.CF_R2_BUCKET || 'jochu-kokuban-files',
    object_count: null, total_bytes: null,
    limit_bytes: R2_LIMIT_BYTES, percent: null,
    truncated: false,
    by_school: null as any,
    unrecorded_bytes: null, unrecorded_count: null,
    notes: [] as string[],
  }
  if (!r2 || typeof r2.list !== 'function') {
    out.notes.push('ファイルストレージに接続できないため取得できません')
    return out
  }
  try {
    const { objects, truncated } = await r2.list(10000)
    out.object_count = objects.length
    out.total_bytes = objects.reduce((a: number, o: any) => a + (o.size || 0), 0)
    out.percent = pct(out.total_bytes, out.limit_bytes)
    out.truncated = truncated
    out.available = true
    if (truncated) out.notes.push('オブジェクトが10,000件を超えるため、先頭10,000件分の合計です')

    // 学校別内訳: files（添付）と school_backups（バックアップ）の記録から集計
    try {
      const rows = await db.prepare(`
        SELECT s.id, s.code, s.name,
          COALESCE((SELECT SUM(f.size) FROM files f WHERE f.school_id = s.id), 0) as file_bytes,
          COALESCE((SELECT COUNT(*) FROM files f WHERE f.school_id = s.id), 0) as file_count,
          COALESCE((SELECT SUM(b.size_bytes) FROM school_backups b WHERE b.school_id = s.id), 0) as backup_bytes,
          COALESCE((SELECT COUNT(*) FROM school_backups b WHERE b.school_id = s.id), 0) as backup_count
        FROM schools s ORDER BY s.id ASC
      `).all<any>()
      out.by_school = (rows.results || []).map((r: any) => ({
        school_id: r.id, code: r.code, name: r.name,
        file_bytes: r.file_bytes || 0, file_count: r.file_count || 0,
        backup_bytes: r.backup_bytes || 0, backup_count: r.backup_count || 0,
        total_bytes: (r.file_bytes || 0) + (r.backup_bytes || 0),
      }))
      const recordedBytes = out.by_school.reduce((a: number, s: any) => a + s.total_bytes, 0)
      const recordedCount = out.by_school.reduce((a: number, s: any) => a + s.file_count + s.backup_count, 0)
      if (!truncated) {
        out.unrecorded_bytes = Math.max(0, out.total_bytes - recordedBytes)
        out.unrecorded_count = Math.max(0, out.object_count - recordedCount)
      }
    } catch {
      out.notes.push('学校別内訳を取得できませんでした')
    }
  } catch {
    out.notes.push('R2の使用量を取得できませんでした')
  }
  return out
}

export async function getUsage(db: any, r2: any): Promise<any> {
  const [d1, r2u] = await Promise.all([
    d1Usage(db).catch(() => ({ available: false, notes: ['D1の使用量を取得できませんでした'] })),
    r2Usage(db, r2).catch(() => ({ available: false, notes: ['R2の使用量を取得できませんでした'] })),
  ])
  return { fetched_at: new Date().toISOString(), d1, r2: r2u }
}
