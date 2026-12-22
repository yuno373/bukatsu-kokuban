// 全自動システム診断: 毎日朝6時（Asia/Tokyo）に全学校を自己診断し、運営管理者に報告する。
// - Render無料枠で動く形: 常駐タイマー（15分ごと）＋起床後の最初のAPIリクエストで
//   「朝6時を過ぎていて今日まだ実行していない」場合に実行する。1日1回だけ。
// - 実際に攻撃はしない。ログイン失敗・ロック・他校アクセス遮断などの兆候を
//   監査ログとメモリ内カウンタから集計し、学校間分離の整合性を自己テストする。
// - D1読み取りを大量消費しない: 件数はインデックス前提のCOUNT、整合性は
//   存在確認（LIMIT 1）だけ。学校数が増えても1校あたり数クエリで済む。
import webpush from 'web-push'
import { getSecurityEventStats } from './security'
import { cacheInvalidate } from './cache'
import { getSchemaVersion, SCHEMA_VERSION } from './schema'

export type DiagStatus = 'ok' | 'warn' | 'error'
export type DiagCheck = { name: string; status: DiagStatus; message: string }
export type SchoolDiag = {
  school_id: number; code: string; name: string; school_status: string
  status: DiagStatus; checks: DiagCheck[]
}
export type DiagReport = {
  run_date: string; trigger: 'auto' | 'manual'; status: DiagStatus
  started_at: string; finished_at: string
  global_checks: DiagCheck[]; schools: SchoolDiag[]
  summary: { schools: number; ok: number; warn: number; error: number }
}

const DIAG_HOUR_JST = 6

export function jstNowParts(now = new Date()): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false,
  }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value || ''
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: parseInt(get('hour')) % 24 }
}

let _diagTableReady: Promise<void> | null = null
export function ensureDiagnosticsTable(db: any): Promise<void> {
  if (!db) return Promise.resolve()
  if (!_diagTableReady) {
    _diagTableReady = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS diagnostic_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_date TEXT NOT NULL,
        trigger_type TEXT NOT NULL DEFAULT 'auto',
        status TEXT NOT NULL DEFAULT 'ok',
        summary_json TEXT NOT NULL DEFAULT '{}',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`).run()
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_diag_runs_date ON diagnostic_runs(run_date DESC, id DESC)').run().catch(() => {})
      // 自動診断は1日1回だけ（同時実行・再起動の重複防止）
      await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_diag_runs_auto_date
        ON diagnostic_runs(run_date) WHERE trigger_type = 'auto'`).run().catch(() => {})
    })().catch((e: any) => { _diagTableReady = null; throw e })
  }
  return _diagTableReady
}

function worst(checks: DiagCheck[]): DiagStatus {
  if (checks.some((c) => c.status === 'error')) return 'error'
  if (checks.some((c) => c.status === 'warn')) return 'warn'
  return 'ok'
}

function fmtBytes(n: number): string {
  if (!n) return '0B'
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`
}
// SQLiteのCURRENT_TIMESTAMP（UTC、'YYYY-MM-DD HH:MM:SS'）からの経過時間
function ageHours(ts: any): number | null {
  if (!ts) return null
  const t = Date.parse(String(ts).replace(' ', 'T') + (String(ts).includes('Z') ? '' : 'Z'))
  return Number.isNaN(t) ? null : (Date.now() - t) / 3600000
}

// 存在確認だけの軽量チェック（1行でもあれば異常）
async function existsRow(db: any, sql: string, params: any[] = []): Promise<boolean | null> {
  try {
    const row = await db.prepare(sql).bind(...params).first<any>()
    return !!row
  } catch { return null }
}

async function diagnoseSchool(db: any, school: any, audit24h: Record<string, number>,
  memStats: Record<string, number>): Promise<SchoolDiag> {
  const checks: DiagCheck[] = []
  const sid = school.id

  // 主要機能の健全性（投稿・メッセージ・通知・相談・質問・ファイル・アンケート）
  // 1クエリにまとめてD1読み取りを抑える
  try {
    const r = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM users WHERE school_id = ?) as users,
      (SELECT COUNT(*) FROM posts WHERE school_id = ?) as posts,
      (SELECT COUNT(*) FROM messages WHERE school_id = ?) as messages,
      (SELECT COUNT(*) FROM notifications WHERE school_id = ?) as notifications,
      (SELECT COUNT(*) FROM consultations WHERE school_id = ?) as consultations,
      (SELECT COUNT(*) FROM questions WHERE school_id = ?) as questions,
      (SELECT COUNT(*) FROM files WHERE school_id = ?) as files,
      (SELECT COUNT(*) FROM surveys WHERE school_id = ?) as surveys,
      (SELECT COUNT(*) FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE u.school_id = ? AND s.expires_at < datetime('now')) as expired_sessions
    `).bind(sid, sid, sid, sid, sid, sid, sid, sid, sid).first<any>()
    checks.push({
      name: '主要機能（投稿・通知・相談・メッセージ等）', status: 'ok',
      message: `ユーザー${r?.users || 0}人 / 投稿${r?.posts || 0}件 / メッセージ${r?.messages || 0}件 / 通知${r?.notifications || 0}件 / 相談${r?.consultations || 0}件 / 質問${r?.questions || 0}件 / ファイル${r?.files || 0}件 / アンケート${r?.surveys || 0}件`,
    })
    if ((r?.expired_sessions || 0) > 1000) {
      checks.push({ name: '期限切れセッション', status: 'warn', message: `${r.expired_sessions}件たまっています` })
    }
    if (school.status === 'active' && (r?.users || 0) === 0) {
      checks.push({ name: 'ユーザー登録', status: 'warn', message: 'ユーザーが0人です（初期設定が未完了の可能性）' })
    }
  } catch {
    checks.push({ name: '主要機能（投稿・通知・相談・メッセージ等）', status: 'error', message: '件数を取得できませんでした（テーブル欠落の可能性）' })
  }

  // 学校間分離の自己テスト: 他校と混ざった参照・所属不明データが無いか
  const isolationTests: [string, string][] = [
    ['投稿の作者が他校', `SELECT 1 FROM posts p JOIN users u ON u.id = p.author_id
      WHERE p.school_id = ? AND u.school_id != p.school_id LIMIT 1`],
    ['メッセージのスレッドが他校', `SELECT 1 FROM messages m JOIN message_threads t ON t.id = m.thread_id
      WHERE m.school_id = ? AND t.school_id != m.school_id LIMIT 1`],
    ['相談の先生・生徒が他校', `SELECT 1 FROM consultations c
      LEFT JOIN users t ON t.id = c.teacher_id LEFT JOIN users s ON s.id = c.student_id
      WHERE c.school_id = ? AND ((t.id IS NOT NULL AND t.school_id != c.school_id)
        OR (s.id IS NOT NULL AND s.school_id != c.school_id)) LIMIT 1`],
    ['通知の宛先が他校', `SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE n.school_id = ? AND u.school_id != n.school_id LIMIT 1`],
    ['所属校が存在しないデータ', `SELECT 1 FROM users u LEFT JOIN schools sc ON sc.id = u.school_id
      WHERE u.school_id = ? AND sc.id IS NULL LIMIT 1`],
  ]
  const isolationBad: string[] = []
  let isolationUnknown = false
  for (const [label, sql] of isolationTests) {
    const found = await existsRow(db, sql, [sid])
    if (found === true) isolationBad.push(label)
    else if (found === null) isolationUnknown = true
  }
  if (isolationBad.length) {
    checks.push({ name: '学校間分離', status: 'error', message: `他校と混ざったデータがあります: ${isolationBad.join('、')}` })
  } else if (isolationUnknown) {
    checks.push({ name: '学校間分離', status: 'warn', message: '一部の分離チェックを実行できませんでした' })
  } else {
    checks.push({ name: '学校間分離', status: 'ok', message: '他校データとの混在はありません' })
  }


  // なりすまし・権限昇格の兆候と権限データの整合性
  // （権限の実体は user_roles。users.role 列との食い違い・不正ロール・
  //   ログイン識別子の重複・先生名へのなりすまし名・未使用の先生用招待コードを見る）
  try {
    const staff = `'admin', 'sub_admin', 'teacher'`
    const allRoles = `'admin', 'sub_admin', 'teacher', 'student', 'captain', 'vice_captain', 'chairman', 'vice_chairman', 'student_council'`
    const r = await db.prepare(`SELECT
      (SELECT COUNT(DISTINCT u.id) FROM users u JOIN user_roles ur ON ur.user_id = u.id
        WHERE u.school_id = ? AND ur.role = 'admin' AND (u.is_active IS NULL OR u.is_active != 0)) as admins,
      (SELECT COUNT(DISTINCT u.id) FROM users u JOIN user_roles ur ON ur.user_id = u.id
        WHERE u.school_id = ? AND ur.role IN (${staff}) AND (u.is_active IS NULL OR u.is_active != 0)) as staff_count,
      (SELECT COUNT(*) FROM users u WHERE u.school_id = ? AND u.role IN (${staff})
        AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role IN (${staff}))) as role_col_only_staff,
      (SELECT COUNT(*) FROM users u WHERE u.school_id = ? AND u.role NOT IN (${staff})
        AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role IN (${staff}))) as role_table_only_staff,
      (SELECT COUNT(*) FROM user_roles ur JOIN users u ON u.id = ur.user_id
        WHERE u.school_id = ? AND ur.role NOT IN (${allRoles})) as invalid_roles,
      (SELECT COUNT(*) FROM users WHERE school_id = ? AND role NOT IN (${allRoles})) as invalid_role_col,
      (SELECT COUNT(*) FROM (SELECT username FROM users WHERE school_id = ? GROUP BY username HAVING COUNT(*) > 1)) as dup_username,
      (SELECT COUNT(*) FROM (SELECT login_id FROM users WHERE school_id = ? AND login_id IS NOT NULL AND login_id != '' GROUP BY login_id HAVING COUNT(*) > 1)) as dup_login_id,
      (SELECT COUNT(*) FROM users u WHERE u.school_id = ? AND u.name IS NOT NULL AND u.name != '' AND EXISTS (
        SELECT 1 FROM users o WHERE o.school_id = u.school_id AND o.id != u.id
          AND (o.username = u.name OR o.login_id = u.name
            OR (o.name = u.name AND (o.role IN (${staff})
              OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = o.id AND ur.role IN (${staff}))))))) as impersonation_names,
      (SELECT COUNT(DISTINCT u.id) FROM users u JOIN sessions se ON se.user_id = u.id
        WHERE u.school_id = ? AND u.is_active = 0 AND se.expires_at > datetime('now')) as inactive_with_session,
      (SELECT COUNT(DISTINCT u.id) FROM users u JOIN user_roles ur ON ur.user_id = u.id
        WHERE u.school_id = ? AND ur.role IN (${staff})
          AND (u.must_change_password = 1 OR u.first_login = 1)
          AND u.created_at < datetime('now', '-7 days')) as staff_setup_stale,
      (SELECT COUNT(*) FROM registration_tokens WHERE school_id = ? AND used = 0
        AND datetime(expires_at) > datetime('now') AND role IN ('teacher', 'sub_admin')) as unused_staff_tokens,
      (SELECT COUNT(*) FROM registration_tokens WHERE school_id = ? AND used = 0
        AND datetime(expires_at) > datetime('now') AND role = 'admin') as unused_admin_tokens,
      (SELECT COUNT(*) FROM registration_tokens WHERE school_id = ? AND used = 0
        AND datetime(expires_at) <= datetime('now')) as expired_unused_tokens,
      (SELECT COUNT(*) FROM profile_change_requests WHERE school_id = ? AND status = 'pending') as pending_profile,
      (SELECT COUNT(*) FROM profile_change_requests WHERE school_id = ? AND status = 'pending'
        AND created_at < datetime('now', '-14 days')) as pending_profile_old,
      (SELECT COALESCE(SUM(size), 0) FROM files WHERE school_id = ?) as files_bytes
    `).bind(...Array(17).fill(sid)).first<any>()
    const denied = memStats['privilege_denied'] || 0
    const inviteFail = memStats['invite_failure'] || 0
    const problems: string[] = []
    let status: DiagStatus = 'ok'
    const bump = (st: DiagStatus, msg: string) => {
      problems.push(msg)
      if (st === 'error') status = 'error'
      else if (status === 'ok') status = 'warn'
    }
    if (school.status === 'active' && !(r?.admins > 0)) bump('error', '有効な管理者アカウントが0人です')
    if (r?.invalid_roles || r?.invalid_role_col) bump('error', `不正なロールが${(r.invalid_roles || 0) + (r.invalid_role_col || 0)}件あります`)
    if (r?.dup_username || r?.dup_login_id) bump('error', `ログインIDの重複があります（username ${r.dup_username || 0}組 / login_id ${r.dup_login_id || 0}組）`)
    if (r?.impersonation_names) bump('warn', `先生・管理者や他人のログインIDと同じ名前のアカウントが${r.impersonation_names}件あります（なりすましの確認が必要です）`)
    if (r?.role_col_only_staff || r?.role_table_only_staff) bump('warn', `権限データの食い違いがあります（role列だけ先生等 ${r.role_col_only_staff || 0}人 / 権限表だけ先生等 ${r.role_table_only_staff || 0}人）`)
    if (r?.inactive_with_session) bump('warn', `停止中なのに有効セッションが残っているアカウントが${r.inactive_with_session}人います`)
    if (r?.staff_setup_stale) bump('warn', `初期設定・初期パスワード変更が7日以上終わっていない先生等が${r.staff_setup_stale}人います`)
    if (r?.unused_admin_tokens) bump('warn', `未使用の管理者用招待コードが${r.unused_admin_tokens}件残っています`)
    if (denied >= 20) bump('error', `直近24時間に管理・運営APIへの権限外アクセスを${denied}回遮断しました`)
    else if (denied >= 3) bump('warn', `直近24時間に管理・運営APIへの権限外アクセスを${denied}回遮断しました`)
    if (inviteFail >= 10) bump('warn', `直近24時間に招待コードの失敗が${inviteFail}回ありました`)
    checks.push({
      name: 'なりすまし・権限昇格の兆候', status,
      message: `管理者${r?.admins || 0}人 / 先生等${r?.staff_count || 0}人 / 権限外アクセス遮断${denied}回 / 招待コード失敗${inviteFail}回 / 未使用の先生用招待コード${r?.unused_staff_tokens || 0}件` +
        (problems.length ? `。${problems.join('。')}` : '。異常なし'),
    })
    if (r?.expired_unused_tokens >= 50 || r?.pending_profile_old > 0) {
      checks.push({
        name: '期限切れ招待コード・承認待ち', status: 'warn',
        message: `期限切れの未使用招待コード${r.expired_unused_tokens || 0}件 / プロフィール承認待ち${r.pending_profile || 0}件（うち14日超 ${r.pending_profile_old || 0}件）`,
      })
    }
    // 使用量（自校分）: 添付ファイルの記録容量。全体の無料枠判定は全体チェック側で行う
    checks.push({
      name: '使用量（自校の添付ファイル）', status: 'ok',
      message: `添付ファイル記録容量 ${fmtBytes(r?.files_bytes || 0)}`,
    })
  } catch {
    checks.push({ name: 'なりすまし・権限昇格の兆候', status: 'warn', message: '権限整合性チェックを実行できませんでした' })
  }

  // 権限まわりの操作（直近24時間）: 先生権限の付与・先生用招待コード発行など
  try {
    const r = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM audit_logs WHERE school_id = ? AND created_at >= datetime('now', '-1 day')
        AND ((action = 'role_add' AND detail IN ('admin', 'sub_admin', 'teacher'))
          OR (action = 'user_update' AND (detail LIKE '%role=admin%' OR detail LIKE '%role=sub_admin%' OR detail LIKE '%role=teacher%'
            OR detail LIKE '%roles=%admin%' OR detail LIKE '%roles=%teacher%')))) as staff_grants,
      (SELECT COUNT(*) FROM audit_logs WHERE school_id = ? AND created_at >= datetime('now', '-1 day')
        AND action = 'token_issue' AND target IN ('role:teacher', 'role:sub_admin', 'role:admin')) as staff_token_issues,
      (SELECT COUNT(*) FROM audit_logs WHERE school_id = ? AND created_at >= datetime('now', '-1 day')
        AND action IN ('user_delete', 'user_suspend')) as user_delete_suspend,
      (SELECT COUNT(*) FROM audit_logs WHERE school_id = ? AND created_at >= datetime('now', '-1 day')
        AND action IN ('backup_export', 'backup_restore', 'backup_delete')) as backup_ops
    `).bind(sid, sid, sid, sid).first<any>()
    const grants = r?.staff_grants || 0
    const issues = r?.staff_token_issues || 0
    checks.push({
      name: '権限まわりの操作（24時間）',
      status: grants >= 3 || issues >= 3 ? 'warn' : 'ok',
      message: `先生等権限の付与${grants}件 / 先生用招待コード発行${issues}件 / ユーザー削除・停止${r?.user_delete_suspend || 0}件 / バックアップ取得・復元・削除${r?.backup_ops || 0}件` +
        (grants >= 3 || issues >= 3 ? '（多めです。心当たりがあるか確認してください）' : ''),
    })
  } catch {}

  // バックアップ成否（自校分）: 朝6時の自動バックアップと同時刻のため、
  // 当日分がまだ無くても36時間以内なら正常として扱う
  try {
    const r = await db.prepare(`SELECT COUNT(*) as generations,
        COALESCE(SUM(size_bytes), 0) as total_bytes, MAX(created_at) as latest_at,
        MAX(CASE WHEN trigger_type = 'auto' THEN created_at END) as latest_auto_at
      FROM school_backups WHERE school_id = ?`).bind(sid).first<any>()
    const latestAge = ageHours(r?.latest_at)
    const schoolAge = ageHours(school.created_at)
    let status: DiagStatus = 'ok'
    let note = ''
    if (!r?.generations) {
      if (schoolAge !== null && schoolAge > 36) { status = 'error'; note = 'バックアップが1件もありません' }
      else note = 'まだバックアップはありません（作成直後の学校）'
    } else if (latestAge !== null && latestAge > 72) { status = 'error'; note = `最新バックアップが約${Math.floor(latestAge)}時間前です` }
    else if (latestAge !== null && latestAge > 36) { status = 'warn'; note = `最新バックアップが約${Math.floor(latestAge)}時間前です` }
    checks.push({
      name: 'バックアップ', status,
      message: `${r?.generations || 0}世代 / 合計${fmtBytes(r?.total_bytes || 0)} / 最新 ${r?.latest_at || 'なし'}（自動 ${r?.latest_auto_at || 'なし'}）` +
        (note ? `。${note}` : ''),
    })
  } catch {
    checks.push({ name: 'バックアップ', status: 'warn', message: 'バックアップ状況を取得できませんでした' })
  }

  // 攻撃の兆候（直近24時間）: ログイン失敗・ロック・他校アクセス遮断
  const loginFailures = memStats['login_failure'] || 0
  const locks = Math.max(memStats['login_lock'] || 0, audit24h['login_locked'] || 0)
  const crossBlocked = Math.max(memStats['cross_school_blocked'] || 0, audit24h['cross_school_blocked'] || 0)
  if (locks >= 5 || loginFailures >= 100) {
    checks.push({
      name: '総当たり攻撃の兆候', status: 'error',
      message: `直近24時間にログイン失敗${loginFailures}回・ロック${locks}件。外部からの総当たりの可能性があります`,
    })
  } else if (locks >= 1 || loginFailures >= 20) {
    checks.push({
      name: '総当たり攻撃の兆候', status: 'warn',
      message: `直近24時間にログイン失敗${loginFailures}回・ロック${locks}件ありました`,
    })
  } else {
    checks.push({
      name: '総当たり攻撃の兆候', status: 'ok',
      message: `直近24時間のログイン失敗${loginFailures}回・ロック${locks}件（異常なし）`,
    })
  }
  let crossDb = 0, crossLocked = 0, crossActors = 0
  try {
    const r = await db.prepare(`SELECT COUNT(*) as cnt,
        SUM(CASE WHEN action_taken = 'locked' THEN 1 ELSE 0 END) as locked,
        COUNT(DISTINCT actor_id) as actors
      FROM cross_school_blocks WHERE school_id = ? AND created_at >= datetime('now', '-1 day')`)
      .bind(sid).first<any>()
    crossDb = r?.cnt || 0; crossLocked = r?.locked || 0; crossActors = r?.actors || 0
  } catch {}
  const crossTotal = Math.max(crossBlocked, crossDb)
  checks.push({
    name: '他校アクセスの遮断',
    status: crossTotal >= 5 || crossLocked > 0 ? 'error' : crossTotal > 0 ? 'warn' : 'ok',
    message: crossTotal > 0
      ? `直近24時間に他校データへのアクセス試行を${crossTotal}件遮断しました（実行者${crossActors}人 / ロック${crossLocked}件。運営画面の「遮断履歴」で確認できます）`
      : '直近24時間に他校データへのアクセス試行はありません',
  })
  const pwChanges = audit24h['user_password_change'] || 0
  if (pwChanges >= 10) {
    checks.push({ name: '先生パスワード変更', status: 'warn', message: `直近24時間に${pwChanges}件ありました（多めです）` })
  }
  const bulkDeletes = (audit24h['user_bulk_delete'] || 0) + (audit24h['post_bulk_delete'] || 0)
  if (bulkDeletes > 0) {
    checks.push({ name: '一括削除', status: 'warn', message: `直近24時間に一括削除が${bulkDeletes}件ありました` })
  }

  return {
    school_id: sid, code: school.code, name: school.name,
    school_status: school.status || 'active',
    status: worst(checks), checks,
  }
}

let _running: Promise<DiagReport | null> | null = null

export async function runDiagnostics(db: any, trigger: 'auto' | 'manual'): Promise<DiagReport | null> {
  if (!db) return null
  if (_running) return _running
  _running = (async (): Promise<DiagReport | null> => {
    const started = new Date()
    const { date } = jstNowParts(started)
    await ensureDiagnosticsTable(db)
    if (trigger === 'auto') {
      const done = await db.prepare(
        "SELECT id FROM diagnostic_runs WHERE run_date = ? AND trigger_type = 'auto' LIMIT 1"
      ).bind(date).first<any>().catch(() => null)
      if (done) return null
    }

    const globalChecks: DiagCheck[] = []
    try {
      const t0 = Date.now()
      await db.prepare('SELECT 1').first()
      globalChecks.push({ name: 'データベース接続', status: 'ok', message: `正常（${Date.now() - t0}ms）` })
    } catch (e: any) {
      globalChecks.push({
        name: 'データベース接続', status: 'error',
        message: e?.code === 'd1_limit' ? 'D1の利用上限に達しています' : '接続できません',
      })
    }

    const schoolsRow = await db.prepare(
      "SELECT id, code, name, status, created_at, suspended_at FROM schools WHERE status != 'deleting' ORDER BY id ASC"
    ).all<any>().catch(() => ({ results: [] }))
    const schools = schoolsRow.results || []

    // 直近24時間の監査ログ集計（1クエリで全校分）
    const auditBySchool: Record<number, Record<string, number>> = {}
    try {
      const rows = await db.prepare(
        `SELECT school_id, action, COUNT(*) as cnt FROM audit_logs
         WHERE created_at >= datetime('now', '-1 day') AND school_id IS NOT NULL
         GROUP BY school_id, action`
      ).all<any>()
      for (const r of rows.results || []) {
        auditBySchool[r.school_id] = auditBySchool[r.school_id] || {}
        auditBySchool[r.school_id][r.action] = r.cnt || 0
      }
    } catch {}
    const memByCode = getSecurityEventStats(24)

    // 運営ログインへの攻撃兆候
    try {
      const opsLocks = await db.prepare(
        `SELECT COUNT(*) as cnt FROM ops_audit_logs
         WHERE action = 'operator_login_locked' AND created_at >= datetime('now', '-1 day')`
      ).first<any>()
      const opsFailures = memByCode['ops']?.['ops_login_failure'] || 0
      const opsLockCount = Math.max(opsLocks?.cnt || 0, memByCode['ops']?.['ops_login_lock'] || 0)
      globalChecks.push({
        name: '運営ログインへの攻撃兆候',
        status: opsLockCount >= 1 || opsFailures >= 20 ? 'warn' : 'ok',
        message: `直近24時間の失敗${opsFailures}回・ロック${opsLockCount}件`,
      })
    } catch {}


    // スキーマ版数（初期化が最新形まで進んでいるか）
    try {
      const v = await getSchemaVersion(db)
      globalChecks.push({
        name: 'データベースの形（スキーマ）',
        status: v === SCHEMA_VERSION ? 'ok' : 'warn',
        message: v === SCHEMA_VERSION ? `最新（${v}）` : `版数が古いか未記録です（現在 ${v || 'なし'} / 最新 ${SCHEMA_VERSION}）`,
      })
    } catch {}

    // 使用量（全体）: D1自前集計（UTC日。朝6時JSTはUTC日が21時間進んだ時点）と
    // 添付＋バックアップの記録容量。無料枠: D1読み500万行/日・書き10万行/日、R2 10GB。
    // 公式集計は運営画面の「使用量・遮断履歴」が正で、ここは朝の早期警告用。
    try {
      const utcToday = new Date().toISOString().slice(0, 10)
      const usage = await db.prepare(
        'SELECT date, rows_read, rows_written, queries FROM d1_usage_daily ORDER BY date DESC LIMIT 2'
      ).all<any>().catch(() => ({ results: [] }))
      const rows = usage.results || []
      const cur = rows.find((r: any) => r.date === utcToday) || rows[0]
      const readPct = cur ? Math.round((cur.rows_read || 0) / 5000000 * 1000) / 10 : 0
      const writePct = cur ? Math.round((cur.rows_written || 0) / 100000 * 1000) / 10 : 0
      const cap = await db.prepare(`SELECT
          (SELECT COALESCE(SUM(size), 0) FROM files) as files_bytes,
          (SELECT COALESCE(SUM(size_bytes), 0) FROM school_backups) as backup_bytes,
          (SELECT COUNT(*) FROM schools WHERE status = 'suspended'
             AND suspended_at IS NOT NULL AND suspended_at < datetime('now', '-12 days')) as deletion_due_soon,
          (SELECT COUNT(*) FROM user_roles ur LEFT JOIN users u ON u.id = ur.user_id WHERE u.id IS NULL) as orphan_roles,
          (SELECT COUNT(*) FROM sessions se LEFT JOIN users u ON u.id = se.user_id WHERE u.id IS NULL) as orphan_sessions,
          (SELECT COUNT(*) FROM operators) as operators
        `).first<any>().catch(() => null)
      const recordedBytes = (cap?.files_bytes || 0) + (cap?.backup_bytes || 0)
      const r2Pct = Math.round(recordedBytes / (10 * 1024 * 1024 * 1024) * 1000) / 10
      const worstPct = Math.max(readPct, writePct, r2Pct)
      globalChecks.push({
        name: '使用量（無料枠）',
        status: worstPct >= 90 ? 'error' : worstPct >= 70 ? 'warn' : 'ok',
        message: cur
          ? `D1 ${cur.date}(UTC) 読み${cur.rows_read || 0}行（${readPct}%）/ 書き${cur.rows_written || 0}行（${writePct}%）/ クエリ${cur.queries || 0}回、添付＋バックアップ記録容量 ${fmtBytes(recordedBytes)}（R2無料枠の${r2Pct}%）`
          : `D1使用量の集計がまだありません。添付＋バックアップ記録容量 ${fmtBytes(recordedBytes)}（R2無料枠の${r2Pct}%）`,
      })
      if (cap?.orphan_roles || cap?.orphan_sessions) {
        globalChecks.push({
          name: '孤児データ', status: 'warn',
          message: `所属ユーザーがいない権限${cap.orphan_roles || 0}件 / セッション${cap.orphan_sessions || 0}件があります`,
        })
      }
      if (cap?.deletion_due_soon) {
        globalChecks.push({
          name: '解約学校のデータ削除期限', status: 'warn',
          message: `停止から12日以上たった学校が${cap.deletion_due_soon}校あります（15日で自動削除されます）`,
        })
      }
      globalChecks.push({
        name: '運営アカウント', status: cap?.operators > 0 ? 'ok' : 'error',
        message: `運営管理者${cap?.operators || 0}人`,
      })
    } catch {
      globalChecks.push({ name: '使用量（無料枠）', status: 'warn', message: '使用量を取得できませんでした' })
    }

    // バックアップ成否（全体）: 直近24時間の自動バックアップ失敗記録
    try {
      const r = await db.prepare(`SELECT
          SUM(CASE WHEN action = 'backup_auto_alert' THEN 1 ELSE 0 END) as alerts,
          SUM(CASE WHEN action = 'backup_auto' THEN 1 ELSE 0 END) as oks
        FROM ops_audit_logs WHERE created_at >= datetime('now', '-1 day')
          AND action IN ('backup_auto', 'backup_auto_alert')`).first<any>()
      globalChecks.push({
        name: '自動バックアップ（全体）',
        status: (r?.alerts || 0) > 0 ? 'error' : 'ok',
        message: (r?.alerts || 0) > 0
          ? `直近24時間に失敗を含む自動バックアップが${r.alerts}回ありました（成功記録${r.oks || 0}回）`
          : `直近24時間の失敗記録はありません（成功記録${r?.oks || 0}回）`,
      })
    } catch {}

    // 学校が特定できない兆候（招待コード失敗・初期設定の再試行など）
    try {
      let inviteFail = 0, initAttempts = 0, denied = 0
      for (const stats of Object.values(memByCode)) {
        inviteFail += stats['invite_failure'] || 0
        initAttempts += stats['init_attempt'] || 0
        denied += stats['privilege_denied'] || 0
      }
      globalChecks.push({
        name: 'なりすまし・権限昇格の兆候（全体）',
        status: initAttempts > 0 || denied >= 20 ? 'warn' : 'ok',
        message: `直近24時間: 権限外アクセス遮断${denied}回 / 招待コード失敗${inviteFail}回 / 初期設定の再試行${initAttempts}回`,
      })
    } catch {}

    // 前回の自動診断からの間隔（朝6時に起きられず抜けた日がないか）
    if (trigger === 'auto') {
      try {
        const prev = await db.prepare(
          "SELECT run_date, created_at FROM diagnostic_runs WHERE trigger_type = 'auto' AND run_date < ? ORDER BY id DESC LIMIT 1"
        ).bind(date).first<any>()
        if (prev) {
          const gap = ageHours(prev.created_at)
          globalChecks.push({
            name: '前回の自動診断',
            status: gap !== null && gap > 48 ? 'warn' : 'ok',
            message: `前回 ${prev.run_date}（約${gap !== null ? Math.floor(gap) : '?'}時間前）` +
              (gap !== null && gap > 48 ? '。朝6時の診断が抜けた日があります' : ''),
          })
        }
      } catch {}
    }

    const schoolDiags: SchoolDiag[] = []
    for (const school of schools) {
      schoolDiags.push(await diagnoseSchool(
        db, school, auditBySchool[school.id] || {}, memByCode[school.code] || {}))
    }

    const summary = {
      schools: schoolDiags.length,
      ok: schoolDiags.filter((s) => s.status === 'ok').length,
      warn: schoolDiags.filter((s) => s.status === 'warn').length,
      error: schoolDiags.filter((s) => s.status === 'error').length,
    }
    const status = worst([...globalChecks, ...schoolDiags.map((s) => ({ name: s.name, status: s.status, message: '' }))])
    const report: DiagReport = {
      run_date: date, trigger, status,
      started_at: started.toISOString(), finished_at: new Date().toISOString(),
      global_checks: globalChecks, schools: schoolDiags, summary,
    }

    try {
      await db.prepare(
        'INSERT INTO diagnostic_runs (run_date, trigger_type, status, summary_json) VALUES (?, ?, ?, ?)'
      ).bind(date, trigger, status, JSON.stringify(report).slice(0, 200000)).run()
    } catch (e: any) {
      // 自動診断の同日重複（ユニーク制約）は正常系として扱う
      if (trigger === 'auto' && /unique|constraint/i.test(String(e?.message || e))) return null
      throw e
    }
    // 古い診断結果は90日で消す（ため込み防止）
    await db.prepare("DELETE FROM diagnostic_runs WHERE created_at < datetime('now', '-90 days')").run().catch(() => {})

    await reportToAdmins(db, report).catch(() => {})
    return report
  })().finally(() => { _running = null })
  return _running
}

// 運営管理者への報告（運営ログ＋バッジ用）と、異常があった学校の管理者へのシステム連絡
async function reportToAdmins(db: any, report: DiagReport): Promise<void> {
  const label = report.status === 'error' ? '異常' : report.status === 'warn' ? '警告' : '正常'
  const detail = `システム診断（${report.trigger === 'auto' ? '自動・朝6時' : '手動'}）: ${label} / 全${report.summary.schools}校中 正常${report.summary.ok}・警告${report.summary.warn}・異常${report.summary.error}`
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS ops_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operator_id INTEGER, operator_name TEXT, action TEXT NOT NULL, detail TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`).run()
    await db.prepare('INSERT INTO ops_audit_logs (operator_id, operator_name, action, detail) VALUES (NULL, ?, ?, ?)')
      .bind('システム診断', report.status === 'ok' ? 'diagnostic_ok' : 'diagnostic_alert', detail).run()
  } catch {}

  // 警告・異常のときは運営管理者の端末へプッシュ通知も自動送信する
  // （正常時は運営ログ＋診断画面への自動報告のみで、毎朝のプッシュはしない）
  if (report.status !== 'ok') {
    await pushToOperators(db, report, detail).catch(() => {})
  }

  // 警告・異常の学校は、その学校の管理者・副管理者にも自校分だけ知らせる
  for (const s of report.schools) {
    if (s.status === 'ok') continue
    const bad = s.checks.filter((c) => c.status !== 'ok')
    const body = `朝のシステム診断で${s.status === 'error' ? '異常' : '警告'}が見つかりました。` +
      bad.map((c) => `${c.name}: ${c.message}`).join(' / ') +
      '（管理画面の「診断」タブで確認できます）'
    try {
      const admins = await db.prepare(
        `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
         WHERE u.school_id = ? AND ur.role IN ('admin', 'sub_admin')`
      ).bind(s.school_id).all<any>()
      await Promise.all((admins.results || []).map((r: any) =>
        db.prepare("INSERT INTO notifications (school_id, user_id, type, title, body, created_by) VALUES (?, ?, 'system_notice', ?, ?, NULL)")
          .bind(s.school_id, r.id, 'システム連絡：システム診断の結果', body.slice(0, 1000)).run().catch(() => {})
      ))
      if (admins.results?.length) { cacheInvalidate('notif:'); cacheInvalidate('notifcount:') }
    } catch {}
  }
}

// 運営管理者の端末へのプッシュ通知（/opsで「通知を有効にする」を押した端末だけ）
async function pushToOperators(db: any, report: DiagReport, detail: string): Promise<void> {
  const publicKey = process.env.VAPID_PUBLIC_KEY || ''
  const privateKey = process.env.VAPID_PRIVATE_KEY || ''
  if (!publicKey || !privateKey) return
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', publicKey, privateKey)
  const rows = await db.prepare(
    'SELECT id, subscription FROM operator_push_subscriptions'
  ).all<any>().catch(() => ({ results: [] }))
  if (!rows.results?.length) return
  const badSchools = report.schools.filter((s) => s.status !== 'ok')
    .map((s) => `${s.name}（${s.status === 'error' ? '異常' : '警告'}）`).join('、')
  const payload = JSON.stringify({
    title: report.status === 'error' ? '🚨 システム診断で異常を検知' : '⚠️ システム診断で警告を検知',
    body: (badSchools ? badSchools + '。' : '') + detail,
    type: 'diagnostic', level: report.status === 'error' ? 'emergency' : 'warning', url: '/ops',
  })
  await Promise.allSettled(rows.results.map(async (r: any) => {
    try {
      await webpush.sendNotification(JSON.parse(r.subscription), payload, { TTL: 24 * 60 * 60, urgency: 'high' })
    } catch (e: any) {
      const sc = e?.statusCode || e?.errors?.[0]?.statusCode
      if (sc === 410 || sc === 404 || sc === 403) {
        await db.prepare('DELETE FROM operator_push_subscriptions WHERE id = ?').bind(r.id).run().catch(() => {})
      }
    }
  }))
}

let _lastAutoCheckAt = 0
// 朝6時（JST）を過ぎていて今日まだ自動診断していなければ実行する。
// リクエスト処理を止めないよう呼び出し側は待たない。確認自体は10分に1回まで。
export function maybeRunDailyDiagnostics(db: any): void {
  if (!db) return
  const now = Date.now()
  if (now - _lastAutoCheckAt < 10 * 60 * 1000) return
  _lastAutoCheckAt = now
  const { hour } = jstNowParts()
  if (hour < DIAG_HOUR_JST) return
  runDiagnostics(db, 'auto').catch((e) => console.error('[diagnostics] auto run failed', e))
}

export async function getLatestDiagnostics(db: any): Promise<any | null> {
  if (!db) return null
  await ensureDiagnosticsTable(db)
  const row = await db.prepare(
    'SELECT id, run_date, trigger_type, status, summary_json, created_at FROM diagnostic_runs ORDER BY id DESC LIMIT 1'
  ).first<any>().catch(() => null)
  if (!row) return null
  let report: any = null
  try { report = JSON.parse(row.summary_json) } catch {}
  return { id: row.id, run_date: row.run_date, trigger: row.trigger_type, status: row.status, created_at: row.created_at, report }
}

export async function getDiagnosticsHistory(db: any, limit = 14): Promise<any[]> {
  if (!db) return []
  await ensureDiagnosticsTable(db)
  const rows = await db.prepare(
    'SELECT id, run_date, trigger_type, status, created_at FROM diagnostic_runs ORDER BY id DESC LIMIT ?'
  ).bind(Math.min(60, Math.max(1, limit))).all<any>().catch(() => ({ results: [] }))
  return rows.results || []
}
