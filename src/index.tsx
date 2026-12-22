import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { compress } from 'hono/compress'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import webpush from 'web-push'
import auth from './routes/auth'
import posts from './routes/posts'
import messages from './routes/messages'
import admin from './routes/admin'
import questions from './routes/questions'
import surveys from './routes/surveys'
import checklist from './routes/checklist'
import upload from './routes/upload'
import ops from './routes/ops'
import { opsHtml } from './ops-page'
import { ensureSchools, getSchoolByCode } from './school'
import { maybeRunDueSchoolDeletions } from './school-deletion'
import { maybeRunDailyDiagnostics } from './diagnostics'
import { maybeRunDailyBackups } from './backup'
import { createD1Client, isD1LimitError, D1_LIMIT_MESSAGE } from './d1-client'
import { createR2Client } from './r2-client'
import { sendPushToRow } from './push'
import { getCookie } from 'hono/cookie'
import { hashSessionId, clientIp, rateLimit, RATE_LIMIT_ERROR, auditLog, recordSecurityEvent } from './security'
import { getAuthUser } from './cache'
import { crossSchoolGuard } from './cross-school-guard'

type Env = { DB: any; R2: any; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }
const app = new Hono<{ Bindings: Env }>()
let db: any, r2: any
try { db = createD1Client(); r2 = createR2Client() } catch {}

// 不足カラム追加は src/schema.ts の ensureSchema に統合済み

// 解約後15日経過した学校データの定期削除チェック（常駐時の保険。
// 無料枠で眠っている間はタイマーが止まるため、起床後の最初のAPIリクエストでも確認する）
const _deletionTimer = setInterval(() => { if (db) maybeRunDueSchoolDeletions(db, r2) }, 6 * 60 * 60 * 1000)
if (typeof (_deletionTimer as any)?.unref === 'function') (_deletionTimer as any).unref()

// 全自動システム診断: 毎日朝6時（Asia/Tokyo）に全学校をチェックして運営管理者に報告する。
// 無料枠で眠っている間はタイマーが止まるため、起床後の最初のAPIリクエストでも確認する。
const _diagTimer = setInterval(() => { if (db) { maybeRunDailyDiagnostics(db); maybeRunDailyBackups(db, r2) } }, 15 * 60 * 1000)
if (typeof (_diagTimer as any)?.unref === 'function') (_diagTimer as any).unref()

// 起床直後の初回APIを待たせないよう、初期化を裏で先行開始する
if (db) ensureSchools(db).catch(() => {})

app.use('*', async (c, next) => {
  if (!db) {
    try { db = createD1Client() } catch (e) { console.error('[D1 init]', e) }
  }
  if (!r2) {
    try { r2 = createR2Client() } catch (e) { console.error('[R2 init]', e) }
  }
  c.env = { ...c.env, DB: db, R2: r2 }
  if (db && new URL(c.req.url).pathname.startsWith('/api/')) {
    try { await ensureSchools(db) } catch (e: any) {
      if (e?.code === 'd1_limit') throw e
      // 初期化失敗を黙って握りつぶすと原因不明のまま全APIが落ちるので必ずログに残す
      console.error('[ensureSchools] 初期化に失敗しました', e)
    }
    // 解約（停止）から15日過ぎた学校データの自動削除（6時間に1回まで、応答は止めない）
    maybeRunDueSchoolDeletions(db, r2)
    // 朝6時を過ぎていたら全自動システム診断（1日1回、応答は止めない）
    maybeRunDailyDiagnostics(db)
    // 朝6時の診断と合わせて自動バックアップ（1校1日1回、直近7世代をR2に保持）
    maybeRunDailyBackups(db, r2)
  }
  await next()
})

app.onError((err, c) => {
  if (isD1LimitError(err)) return c.json({ error: D1_LIMIT_MESSAGE, code: 'd1_limit' }, 503)
  console.error('[unhandled]', err)
  // 内部エラー詳細（例外メッセージ・SQL等）はクライアントに返さない
  return c.json({ error: 'サーバーエラーが発生しました' }, 500)
})

// 静的ファイル・HTML・JSONをgzip圧縮（app.js 337KB→約83KB）
app.use('*', compress())
// 巨大リクエストでメモリを圧迫されないよう上限を付ける（アップロード上限10MB＋余裕）
app.use('/api/*', bodyLimit({
  maxSize: 25 * 1024 * 1024,
  onError: (c) => c.json({ error: '送信サイズが大きすぎます（上限25MB）' }, 413),
}))
// API応答は共有タブレットのキャッシュに残さない
app.use('/api/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('Pragma', 'no-cache')
})

// CSRF対策: 状態変更APIは同一オリジンからのリクエストのみ許可
// （CookieはSameSite=Laxだが、多層防御としてOrigin/Referer/Sec-Fetch-Siteも検証する）
app.use('/api/*', async (c, next) => {
  const method = c.req.method
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const secFetchSite = c.req.header('sec-fetch-site')
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      return c.json({ error: '不正なリクエストです' }, 403)
    }
    const origin = c.req.header('origin') || c.req.header('referer') || ''
    const path = new URL(c.req.url).pathname
    // ブラウザのfetchは必ずOriginを付ける。どれも無い状態変更リクエストは
    // 正規画面からのものではないため弾く（CSPレポートだけ例外）
    if (!origin && secFetchSite !== 'same-origin' && path !== '/api/csp-report') {
      return c.json({ error: '不正なリクエストです' }, 403)
    }
    if (origin) {
      try {
        const originHost = new URL(origin).host
        const host = c.req.header('host') || ''
        const allowed = ['surface-7tsp.onrender.com', 'localhost:3000', '127.0.0.1:3000']
        if (originHost !== host && !allowed.includes(originHost)) {
          return c.json({ error: '不正なリクエストです' }, 403)
        }
      } catch {
        return c.json({ error: '不正なリクエストです' }, 403)
      }
    }
  }
  await next()
})

// 全体レート制限（学校の共有IPでも通常利用に当たらない緩い上限。
// 個別の厳しい制限は各ルート側にある）
app.use('/api/*', async (c, next) => {
  const ip = clientIp(c)
  const isWrite = c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS'
  const ok = isWrite
    ? rateLimit(`global-write:${ip}`, 600, 60 * 1000)
    : rateLimit(`global-read:${ip}`, 3000, 60 * 1000)
  if (!ok) return c.json({ error: '操作が多すぎます。少し待ってからもう一度お試しください' }, 429)
  await next()
})

app.use('/api/*', cors({ origin: ['https://surface-7tsp.onrender.com', 'http://localhost:3000'], credentials: true }))
// セキュリティヘッダー。
// script-srcの'unsafe-inline'はインラインonclickが全体に残っているため現時点では外せない
// （外すと全ボタンが壊れる）。代わりにobject-src/base-uri/form-action等で被害範囲を絞り、
// ユーザー入力はesc()でエスケープ徹底＋サーバー側入力検証でXSS自体を防ぐ。
app.use('*', secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'"],
    styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
    fontSrc: ["'self'", "https://cdn.jsdelivr.net", "data:"],
    imgSrc: ["'self'", "data:"],
    connectSrc: ["'self'"],
    frameAncestors: ["'none'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameSrc: ["'none'"],
    workerSrc: ["'self'"],
    manifestSrc: ["'self'"],
    reportUri: ['/api/csp-report'],
  },
  strictTransportSecurity: 'max-age=31536000; includeSubDomains',
  xContentTypeOptions: 'nosniff',
  referrerPolicy: 'strict-origin-when-cross-origin',
  xFrameOptions: 'DENY',
  permissionsPolicy: {
    camera: [],
    microphone: [],
    geolocation: [],
    payment: [],
    usb: [],
  },
  crossOriginOpenerPolicy: 'same-origin',
  crossOriginResourcePolicy: 'same-origin',
  xPermittedCrossDomainPolicies: 'none',
  originAgentCluster: true,
}))

// CSP違反レポート受付
app.post('/api/csp-report', async (c) => {
  if (!rateLimit(`csp:${clientIp(c)}`, 20, 60 * 1000)) return c.json({ ok: true })
  try {
    const text = await c.req.text()
    if (text.length <= 4096) console.log('[CSP-Report]', text.slice(0, 1000))
  } catch {}
  return c.json({ ok: true })
})

// 他校アクセスの即時遮断（他校URL・他校ID指定）。詳細は cross-school-guard.ts。
// 学校判定はURLではなくセッション側のschool_idを正とする。
app.use('/api/*', crossSchoolGuard)

// 初期パスワードのままでは他の操作をさせない（変更するまで遮断）。
// 許可するのは本人確認・初回設定・パスワード変更・ログアウトのみ。
app.use('/api/*', async (c, next) => {
  const path = new URL(c.req.url).pathname
  const allowed = ['/api/auth/me', '/api/auth/setup', '/api/auth/password', '/api/auth/logout', '/api/auth/login', '/api/auth/init', '/api/auth/register']
  if (allowed.includes(path) || path.startsWith('/api/ops/')) return next()
  const user = await getAuthUser(c).catch(() => null)
  if (user && (user.must_change_password || user.first_login)) {
    return c.json({ error: '初期パスワードの変更が必要です。初回設定で新しいパスワードを設定してください', code: 'must_change_password' }, 403)
  }
  await next()
})

// 権限昇格の試行を診断用に記録する。生徒セッションで管理・運営APIが
// 403になった回数を数える（初期パスワード遮断より後ろに置くことで、
// 初回設定待ちの正規ユーザーを誤って数えない）。
app.use('/api/admin/*', async (c, next) => {
  await next()
  if (c.res.status === 403) {
    const actor = await getAuthUser(c).catch(() => null)
    if (actor) recordSecurityEvent('privilege_denied', actor.school_code || '')
  }
})
app.use('/api/ops/*', async (c, next) => {
  await next()
  if (c.res.status === 403) {
    const actor = await getAuthUser(c).catch(() => null)
    if (actor) recordSecurityEvent('privilege_denied', actor.school_code || '')
  }
})

app.route('/api/auth', auth)
app.route('/api/posts', posts)
app.route('/api/messages', messages)
app.route('/api/admin', admin)
app.route('/api/questions', questions)
app.route('/api/surveys', surveys)
app.route('/api/checklist', checklist)
app.route('/api/upload', upload)
app.route('/api/ops', ops)

// 運営管理者用「管理システム」画面
app.get('/ops', (c) => { c.header('Cache-Control', 'no-cache'); return c.html(opsHtml) })

// 学校の公開情報（ログイン画面の学校名・部活・委員会表示用。個人情報は含まない）
app.get('/api/schools/:code', async (c) => {
  if (!c.env.DB) return c.json({ error: '見つかりません' }, 404)
  await ensureSchools(c.env.DB)
  const school = await getSchoolByCode(c.env.DB, c.req.param('code'))
  if (!school) return c.json({ error: '学校が見つかりません' }, 404)
  return c.json({ school: { code: school.code, name: school.name, status: school.status, clubs: school.clubs, committees: school.committees } })
})

app.get('/api/notifications/vapid-key', (c) => {
  const publicKey = c.env.VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY || ''
  return c.json({ publicKey })
})

// Initialize web-push with VAPID keys
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || ''
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || ''
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)
}

const _wbgtCache = new Map<string, { data: any; time: number }>()
app.get('/api/wbgt', async (c) => {
  const schoolCode = String(c.req.query('school') || 'jochu').trim().toLowerCase()
  const hit = _wbgtCache.get(schoolCode)
  if (hit && Date.now() - hit.time < 300000) return c.json(hit.data)
  const school = c.env.DB ? await getSchoolByCode(c.env.DB, schoolCode).catch(() => null) : null
  const lat = school?.latitude ?? 35.8397
  const lon = school?.longitude ?? 139.3912
  try {
    const resp = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,weather_code`,
      { signal: AbortSignal.timeout(15000) }
    )
    if (resp.ok) {
      const data = await resp.json() as any
      const ta = data?.current?.temperature_2m
      const rh = data?.current?.relative_humidity_2m
      const wc = data?.current?.weather_code
      const weatherMap: Record<number, string> = {0:'☀️',1:'🌤',2:'⛅',3:'☁️',45:'🌫',48:'🌫',51:'🌦',53:'🌦',55:'🌦',56:'🌧',57:'🌧',61:'🌧',63:'🌧',65:'🌧',66:'🌧',67:'🌧',71:'❄️',73:'❄️',75:'❄️',77:'❄️',80:'🌦',81:'🌦',82:'🌦',85:'❄️',86:'❄️',95:'⛈',96:'⛈',99:'⛈'}
      const weatherDesc: Record<number, string> = {0:'快晴',1:'晴れ',2:'薄曇り',3:'曇り',45:'霧',48:'霧',51:'小雨',53:'適度な雨',55:'強い雨',56:'氷雨（弱）',57:'氷雨（強）',61:'雨（弱）',63:'雨（中）',65:'雨（強）',66:'凍雨（弱）',67:'凍雨（強）',71:'雪（弱）',73:'雪（中）',75:'雪（強）',77:'霰',80:'にわか雨（弱）',81:'にわか雨（中）',82:'にわか雨（強）',85:'にわか雪（弱）',86:'にわか雪（強）',95:'雷雨',96:'雹を伴う雷雨',99:'強い雹を伴う雷雨'}
      const weather = wc != null ? (weatherMap[wc] || '') + (weatherDesc[wc] || '') : ''
      if (ta != null && rh != null) {
        const tw = ta * Math.atan(0.151977 * Math.sqrt(rh + 8.313659))
          + Math.atan(ta + rh)
          - Math.atan(rh - 1.676331)
          + 0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh)
          - 4.686035
        const wbgt = 0.7 * tw + 0.3 * ta
        let level = '注意'
        let alert: string|null = null
        if (wbgt >= 31) { level = '危険'; alert = '運動は原則中止' }
        else if (wbgt >= 28) { level = '危険'; alert = '激しい運動は中止' }
        else if (wbgt >= 25) { level = '厳重警戒'; alert = '積極的に休息' }
        else if (wbgt >= 21) { level = '警戒'; alert = 'こまめに休息' }
        const result = { wbgt: Math.round(wbgt * 10) / 10, level, alert, temp: ta, humidity: rh, weather }
        _wbgtCache.set(schoolCode, { data: result, time: Date.now() })
        return c.json(result)
      }
    }
  } catch {}
  return c.json({ wbgt: null, level: null, alert: null })
})

// 気象庁警報コード→日本語(レベル)
const JMA_WARNINGS: Record<string, string> = {'08':'高潮警報','07':'波浪警報','06':'大雪警報','05':'暴風警報','02':'暴風雪警報','03':'大雨警報','04':'洪水警報','10':'大雨注意報','18':'洪水注意報','15':'強風注意報','16':'波浪注意報','14':'雷注意報','13':'風雪注意報','12':'大雪注意報','20':'濃霧注意報','21':'乾燥注意報','22':'なだれ注意報','23':'低温注意報','24':'霜注意報','25':'着氷注意報','26':'着雪注意報','17':'融雪注意報'}
const WARN_LEVEL = (c: string) => ['08','07','06','05','02','03','04'].includes(c) ? 4 : ['10','18','15','16','14','13','12','20','21','22','23','24','25','26','17'].includes(c) ? 2 : 3

// 現在の防災情報を取得（DB通知 + 気象庁自動警報＋予報）
const _disasterCache = new Map<string, { data: any; time: number }>()
app.get('/api/disaster/current', async (c) => {
  const schoolCode = String(c.req.query('school') || 'jochu').trim().toLowerCase()
  const disasterSess = c.env.DB ? await getAuthUser(c).catch(() => null) : null
  const disasterCacheKey = schoolCode + ':' + (disasterSess ? String(disasterSess.school_id || 1) : 'anon')
  const disasterHit = _disasterCache.get(disasterCacheKey)
  if (disasterHit && Date.now() - disasterHit.time < 120000) return c.json(disasterHit.data)
  const disasterSchool = c.env.DB ? await getSchoolByCode(c.env.DB, schoolCode).catch(() => null) : null
  const jmaPref = disasterSchool?.jma_pref_code || '110000'
  const jmaArea = disasterSchool?.jma_area_code || '110010'
  let jma: { title: string; level: number } | null = null
  let forecast: { title: string; level: number } | null = null
  // 1. 気象庁警報API
  try {
    const resp = await fetch(`https://www.jma.go.jp/bosai/warning/data/warning/${jmaPref}.json`, { signal: AbortSignal.timeout(5000) })
    if (resp.ok) {
      const data = await resp.json() as any
      const warnings: { label: string; code: string; level: number }[] = []
      for (const at of (data?.areaTypes || [])) {
        for (const area of (at?.areas || [])) {
          if (area.code === jmaArea) {
            for (const w of (area.warnings || [])) {
              if (w.code && w.status !== '解除' && JMA_WARNINGS[w.code]) warnings.push({ label: JMA_WARNINGS[w.code], code: w.code, level: WARN_LEVEL(w.code) })
            }
          }
        }
      }
      const severityOrder = ['08','07','06','05','02','03','04','10','18','15','16','14','20','21','22','23','24','25','26']
      warnings.sort((a, b) => severityOrder.indexOf(a.code) - severityOrder.indexOf(b.code))
      if (warnings.length > 0) {
        const maxLevel = Math.max(...warnings.map(w => w.level))
        jma = { title: warnings.map(w => w.label).join('、'), level: maxLevel }
      }
    }
  } catch {}
  // 2. 気象庁予報API（大雨・強風を検出）
  try {
    const fResp = await fetch(`https://www.jma.go.jp/bosai/forecast/data/forecast/${jmaPref}.json`, { signal: AbortSignal.timeout(5000) })
    if (fResp.ok) {
      const fData = await fResp.json() as any
      const heavyRain: string[] = []
      let maxFLevel = 0
      for (const report of fData || []) {
        for (const ts of (report?.timeSeries || [])) {
          for (const area of (ts?.areas || [])) {
            if (area.area?.code === jmaArea && area.pops) {
              if (parseInt(area.pops[0]) >= 80) { heavyRain.push('大雨(降水確率' + area.pops[0] + '%)'); maxFLevel = Math.max(maxFLevel, 2) }
            }
            if (area.area?.code === jmaArea && area.weathers) {
              const w = area.weathers[0] || ''
              if (w.includes('雷')) {
                if (!heavyRain.some(h => h.startsWith('雷'))) heavyRain.push('雷注意')
                maxFLevel = Math.max(maxFLevel, 2)
              }
              if (w.includes('激しく') || w.includes('非常に')) {
                if (!heavyRain.some(h => h.startsWith('大雨'))) heavyRain.push('大雨注意')
                maxFLevel = Math.max(maxFLevel, 2)
              }
              if (w.includes('強風') || w.includes('暴風')) { heavyRain.push('強風注意'); maxFLevel = Math.max(maxFLevel, 2) }
            }
          }
        }
      }
      if (heavyRain.length > 0) forecast = { title: heavyRain.join('、'), level: maxFLevel }
    }
  } catch {}
  // 3. DBの管理者防災通知（校内向け指示文のため、セッションの学校と一致する場合のみ）
  let db: any = null
  try {
    const sessUser = c.env.DB ? await getAuthUser(c).catch(() => null) : null
    const canSeeDbNotice = !!sessUser && !!disasterSchool && (sessUser.school_id || 1) === disasterSchool.id
    db = (disasterSchool && canSeeDbNotice) ? await c.env.DB.prepare(
      "SELECT title, body, created_at FROM notifications WHERE school_id = ? AND (type LIKE '%disaster%' OR type LIKE '%災害%') ORDER BY created_at DESC LIMIT 1"
    ).bind(disasterSchool.id).first<any>() : null
  } catch {}
  // マージ
  const parts: string[] = []
  let level = 0
  if (jma) { parts.push(jma.title); level = Math.max(level, jma.level) }
  if (forecast && !jma) { parts.push(forecast.title); level = Math.max(level, forecast.level) }
  if (db) parts.push((db.title || '') + (db.body ? ': ' + db.body : ''))
  const result = { title: parts.length > 0 ? parts.join(' | ') : null, level }
  _disasterCache.set(disasterCacheKey, { data: result, time: Date.now() })
  return c.json(result)
})

// 地震情報（P2PQuake → 緊急地震速報・地震情報）
const SCALE_LABELS: Record<number, string> = {0:'0',1:'1',2:'2',3:'3',4:'4',45:'5弱',46:'5強',50:'5弱',55:'5強',60:'6弱',66:'6強',70:'6弱',77:'6強',80:'7'}
let _eqCache: { data: any; time: number } | null = null
let _eqInFlight: Promise<EqResult|null> | null = null
let _lastEqId = ''
// 地震プッシュ通知（震度5以上は emergency レベルでサイレン）
async function pushEarthquakeAlert(eq: any, db: any, schoolId?: number) {
  try {
    const rows = schoolId
      ? await db.prepare(
          "SELECT ns.user_id, ns.push_subscription FROM notification_settings ns JOIN users u ON u.id = ns.user_id JOIN schools sc ON sc.id = u.school_id AND sc.status = 'active' WHERE u.school_id = ? AND (u.is_active IS NULL OR u.is_active != 0) AND ns.push_enabled = 1 AND (ns.disaster_enabled IS NULL OR ns.disaster_enabled = 1) AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''"
        ).bind(schoolId).all<any>()
      : await db.prepare(
          "SELECT ns.user_id, ns.push_subscription FROM notification_settings ns JOIN users u ON u.id = ns.user_id JOIN schools sc ON sc.id = u.school_id AND sc.status = 'active' WHERE (u.is_active IS NULL OR u.is_active != 0) AND ns.push_enabled = 1 AND (ns.disaster_enabled IS NULL OR ns.disaster_enabled = 1) AND ns.push_subscription IS NOT NULL AND ns.push_subscription != ''"
        ).all<any>()
    if (!rows.results?.length) return
    const title = eq.isEew ? '🚨 緊急地震速報' : '📢 地震情報'
    const body = eq.location + (eq.magnitude != null ? ' M' + eq.magnitude : '') + (eq.scaleLabel ? ' 震度' + eq.scaleLabel : '')
    const level = eq.maxScale >= 45 ? 'emergency' : 'warning'
    const payload = JSON.stringify({ title, body, type: 'disaster', level, url: '/' })
    await Promise.allSettled(rows.results.map((r: any) => sendPushToRow(db, r, payload)))
  } catch {}
}
// 地震情報マージ（複数ソース中最速のものを採用）
type EqResult = { id:string; isEew:boolean; time:string; type:string; magnitude:number|null; depth:string; location:string; maxScale:number; scaleLabel:string; isNew:boolean; serious:boolean; irumaScale:number; irumaScaleLabel:string; tsunamiText:string }
async function _eqRace(): Promise<EqResult|null> {
  const sources = [_fetchP2PQuake(), _fetchWolfx(), _fetchYDITS()]
  const winner = await new Promise<EqResult|null>(resolve => {
    let done = false
    for (const p of sources) {
      p.then(r => { if (!done && r) { done = true; resolve(r) } }).catch(() => {})
    }
    Promise.allSettled(sources).then(() => { if (!done) { done = true; resolve(null) } })
  })
  return winner
}
// P2PQuake: 地震情報＋EEW
const TSUNAMI_MAP: Record<string, string> = {'None':'津波の心配はありません','Unknown':'津波情報不明','Checking':'津波調査中','Watch':'津波注意報','Warning':'津波警報','MajorWarning':'大津波警報'}
async function _fetchP2PQuake(): Promise<EqResult|null> {
  try {
    const resp = await fetch('https://api.p2pquake.net/v2/history?codes=551&codes=556&limit=3', { signal: AbortSignal.timeout(3000) })
    if (!resp.ok) return null
    const list = await resp.json() as any[]
    if (!list?.length) return null
    // EEW (556) 優先、なければ直近の551
    const eew = list.find((d:any) => d.code === 556)
    const top = eew || list[0]
    if (!top) return null
    // EEW556はearthquakeオブジェクトなし → 551からhypocenter補完
    let eq = top.earthquake
    if (!eq && eew && list.some((d:any) => d.code === 551)) {
      const eq551 = list.find((d:any) => d.code === 551)
      eq = eq551?.earthquake || null
    }
    const isEew = top.code === 556
    const id = top.id || top.time || ''
    const maxScale = eq?.maxScale ?? top.maxScale ?? -1
    const scaleLabel = SCALE_LABELS[maxScale] || ''
    // 入間市の震度
    let irumaScale = -1, irumaScaleLabel = ''
    if (top.code === 551 && top.points) {
      const iruma = top.points.find((p:any) => p.addr && p.addr.includes('入間'))
      if (iruma) { irumaScale = iruma.scale; irumaScaleLabel = SCALE_LABELS[iruma.scale] || '' }
    } else if (isEew && top.areas) {
      const saitama = top.areas.find((a:any) => a.name && a.name.includes('埼玉'))
      if (saitama) { irumaScale = saitama.scaleFrom; irumaScaleLabel = SCALE_LABELS[saitama.scaleFrom] || '' }
    }
    // 津波情報
    const tsunamiText = eq?.domesticTsunami ? (TSUNAMI_MAP[eq.domesticTsunami] || eq.domesticTsunami) : ''
    // 発生時刻を優先（top.time は配信時刻、earthquake.time/originTime が実際の地震発生日時）
    const eqTime = isEew ? (top.earthquake?.originTime || top.time || '') : (top.earthquake?.time || top.time || '')
    return { id, isEew, time: eqTime, type: top.code === 551 ? (top.issue?.type||'地震情報') : '緊急地震速報（警報）', magnitude: eq?.magnitude ?? null, depth: eq?.hypocenter?.depth != null ? eq.hypocenter.depth + 'km' : '', location: eq?.hypocenter?.name || '', maxScale, scaleLabel, isNew: id !== _lastEqId, serious: isEew || maxScale >= 40, irumaScale, irumaScaleLabel, tsunamiText }
  } catch { return null }
}
const WOLFX_INT_MAP: Record<string, number> = {'1':10,'2':20,'3':30,'4':40,'5弱':45,'5強':50,'6弱':60,'6強':70,'7':80}
// Wolfx: EEW専用（JMA公式）
async function _fetchWolfx(): Promise<EqResult|null> {
  try {
    const resp = await fetch('https://api.wolfx.jp/jma_eew.json', { signal: AbortSignal.timeout(3000) })
    if (!resp.ok) return null
    const d = await resp.json() as any
    if (!d?.EventID || !d?.Hypocenter) return null
    const maxInt = typeof d.MaxIntensity === 'string' ? (WOLFX_INT_MAP[d.MaxIntensity] || -1) : -1
    const id = d.EventID + '-' + (d.Serial||'0')
    // 入間市（埼玉県南部）の予想震度
    let irumaScale = -1, irumaScaleLabel = ''
    if (d.WarnArea) {
      const saitama = d.WarnArea.find((a:any) => a.Chiiki && a.Chiiki.includes('埼玉'))
      if (saitama && saitama.Shindo1) { irumaScale = WOLFX_INT_MAP[saitama.Shindo1] || -1; irumaScaleLabel = saitama.Shindo1 }
    }
    return { id, isEew: true, time: d.OriginTime || d.AnnouncedTime || '', type: '緊急地震速報', magnitude: d.Magunitude ?? null, depth: d.Depth != null ? d.Depth + 'km' : '', location: d.Hypocenter || '', maxScale: maxInt, scaleLabel: d.MaxIntensity || '', isNew: id !== _lastEqId, serious: true, irumaScale, irumaScaleLabel, tsunamiText: '' }
  } catch { return null }
}
// YDITS: EEW発生中かどうかのみ
async function _fetchYDITS(): Promise<EqResult|null> {
  try {
    const resp = await fetch('https://api.ydits.net/vxse43', { signal: AbortSignal.timeout(3000) })
    if (!resp.ok) return null
    const d = await resp.json() as any
    if (d?.status !== 'OK' || !d?.isEew) return null
    const id = 'ydits-' + (d.time || Date.now())
    return { id, isEew: true, time: d.time || '', type: '緊急地震速報（警報）', magnitude: null, depth: '', location: '', maxScale: -1, scaleLabel: '', isNew: id !== _lastEqId, serious: true, irumaScale: -1, irumaScaleLabel: '', tsunamiText: '' }
  } catch { return null }
}
// テスト地震は学校別スロット。本物の地震キャッシュとは分離し、テスト中も
// 実地震の取得・通知を止めない。表示はセッションの学校が実施校の場合のみ。
const _testEqBySchool = new Map<string, { eq: any; time: number }>()
// テスト表示の有効期限。サーバーのスロット保持とクライアントの自動非表示を揃える。
// 「防災は1時間まで保持」はプッシュ通知の保持時間（src/push.ts TTL）で、バナー表示とは別。
const TEST_EQ_TTL_MS = 3 * 60 * 1000


// 同じ地震の続報（電文ごとに別id）で通知が何通も届かないよう、
// 発生時刻＋震源で束ね、最大震度が上がったときだけ送り直す。
const _eqPushedState = new Map<string, { scale: number; at: number }>()
async function maybePushEarthquake(eq: any) {
  if (!db || !eq) return
  const key = String(eq.time || '') + '|' + String(eq.location || eq.id || '') + (eq.isEew ? '|eew' : '')
  const prev = _eqPushedState.get(key)
  if (prev && (eq.maxScale ?? -1) <= prev.scale) return
  _eqPushedState.set(key, { scale: eq.maxScale ?? -1, at: Date.now() })
  if (_eqPushedState.size > 200) {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    for (const [k, v] of _eqPushedState) if (v.at < cutoff) _eqPushedState.delete(k)
  }
  await pushEarthquakeAlert(eq, db).catch(() => {})
}

// P2P地震情報のWebSocket即時受信。地震・緊急地震速報が出た瞬間に届くので、
// 1分ごとの見張り（予備）より速くプッシュ通知できる。切れたら自動で再接続する。
// 注意: Render無料枠でサーバーが眠っている間は接続も切れるため、その間は検知できない。
let _eqWs: any = null
let _eqWsRetryMs = 5000
function connectEarthquakeWebSocket() {
  const WS = (globalThis as any).WebSocket
  if (!WS || _eqWs) return
  try {
    const ws = new WS('wss://api.p2pquake.net/v2/ws')
    _eqWs = ws
    ws.addEventListener('open', () => { _eqWsRetryMs = 5000; console.log('[earthquake] 即時受信に接続しました') })
    ws.addEventListener('message', (ev: any) => {
      try {
        const d = JSON.parse(String(ev.data))
        if (d?.code !== 551 && d?.code !== 556) return
        const eq = d.earthquake || null
        const isEew = d.code === 556
        const maxScale = eq?.maxScale ?? d.maxScale ?? -1
        if (maxScale > 0 && maxScale <= 30) return
        let irumaScale = -1, irumaScaleLabel = ''
        if (d.code === 551 && d.points) {
          const iruma = d.points.find((pt: any) => pt.addr && pt.addr.includes('入間'))
          if (iruma) { irumaScale = iruma.scale; irumaScaleLabel = SCALE_LABELS[iruma.scale] || '' }
        }
        const result: EqResult = {
          id: d.id || d.time || '', isEew,
          time: isEew ? (eq?.originTime || d.time || '') : (eq?.time || d.time || ''),
          type: d.code === 551 ? (d.issue?.type || '地震情報') : '緊急地震速報（警報）',
          magnitude: eq?.magnitude ?? null,
          depth: eq?.hypocenter?.depth != null ? eq.hypocenter.depth + 'km' : '',
          location: eq?.hypocenter?.name || '',
          maxScale, scaleLabel: SCALE_LABELS[maxScale] || '',
          isNew: true, serious: isEew || maxScale >= 40,
          irumaScale, irumaScaleLabel,
          tsunamiText: eq?.domesticTsunami ? (TSUNAMI_MAP[eq.domesticTsunami] || eq.domesticTsunami) : ''
        }
        _lastEqId = result.id
        _eqCache = { data: { eq: result }, time: Date.now() }
        maybePushEarthquake(result).catch(() => {})
      } catch {}
    })
    const reconnect = (ev: any) => { console.warn('[earthquake] 即時受信が切れました code=' + (ev?.code ?? '?') + ' 再接続します')
      if (_eqWs === ws) _eqWs = null
      const wait = _eqWsRetryMs
      _eqWsRetryMs = Math.min(_eqWsRetryMs * 2, 60000)
      setTimeout(connectEarthquakeWebSocket, wait)
    }
    ws.addEventListener('close', reconnect)
    ws.addEventListener('error', () => { try { ws.close() } catch {} })
  } catch {
    _eqWs = null
    setTimeout(connectEarthquakeWebSocket, _eqWsRetryMs)
    _eqWsRetryMs = Math.min(_eqWsRetryMs * 2, 60000)
  }
}
setTimeout(connectEarthquakeWebSocket, 3000)

// アプリを見ていなくても地震通知が届くよう、サーバー側で1分ごとに地震情報を確認し、
// 新しい地震・緊急地震速報を検知したらプッシュ通知を送る。
// 注意: Render無料枠でサーバーが眠っている間（約15分アクセスなし）はタイマーも止まるため、
// その間の地震は検知できない。起床直後の初回確認では、発生から10分以内の地震だけ通知する
// （古い地震を今起きたように通知しないため）。
let _eqPushingId = ''
function _eqAgeMs(eq: any): number {
  const t = String(eq?.time || '').trim()
  if (!t) return Infinity
  const norm = t.replace(/\//g, '-').replace(' ', 'T')
  const ms = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(norm) ? norm : norm + '+09:00')
  return Number.isNaN(ms) ? Infinity : Date.now() - ms
}
async function pollEarthquakeForPush() {
  if (!db || _eqInFlight) return
  try {
    _eqInFlight = _eqRace().finally(() => { _eqInFlight = null })
    const result = await _eqInFlight
    if (!result) return
    if (result.maxScale > 0 && result.maxScale <= 30) return
    const isFirst = _lastEqId === ''
    const isNew = result.id !== _lastEqId
    _lastEqId = result.id
    result.isNew = isNew && !isFirst
    _eqCache = { data: { eq: result }, time: Date.now() }
    if (!isNew || _eqPushingId === result.id) return
    if (isFirst && _eqAgeMs(result) > 10 * 60 * 1000) return
    _eqPushingId = result.id
    await maybePushEarthquake(result)
  } catch {}
}
const _eqWatchTimer = setInterval(() => { pollEarthquakeForPush() }, 60000)
if (typeof (_eqWatchTimer as any)?.unref === 'function') (_eqWatchTimer as any).unref()
setTimeout(() => { pollEarthquakeForPush() }, 10000)
app.get('/api/earthquake/current', async (c) => {
  const sessUser = c.env.DB ? await getAuthUser(c).catch(() => null) : null
  const testEntry = sessUser ? _testEqBySchool.get(sessUser.school_code || 'jochu') : undefined
  const testActive = !!testEntry && Date.now() - testEntry.time < TEST_EQ_TTL_MS
  if (_eqCache && Date.now() - _eqCache.time < 60000) {
    const realEq = _eqCache.data.eq
    // 本物の深刻な地震が出ている間はテストより実地震を優先する
    if (testActive && !(realEq && realEq.serious && realEq.isNew)) {
      return c.json({ eq: { ...testEntry!.eq, isNew: Date.now() - testEntry!.time < 5000 } })
    }
    _eqCache.data.eq.isNew = _eqCache.data.eq.id !== _lastEqId
    return c.json(_eqCache.data)
  }
  if (!_eqInFlight) _eqInFlight = _eqRace().finally(() => { _eqInFlight = null })
  const result = await _eqInFlight
  if (!result) return c.json({ eq: testActive ? { ...testEntry!.eq, isNew: Date.now() - testEntry!.time < 5000 } : null })
  // 震度3以下は表示しない
  if (result.maxScale > 0 && result.maxScale <= 30) return c.json({ eq: testActive ? { ...testEntry!.eq, isNew: Date.now() - testEntry!.time < 5000 } : null })
  // 地震の発生時刻が1分以上前かつEEWでなければ古い地震として無視（サーバー再起動対策）
  if (_lastEqId === '') {
    // サーバー再起動直後: 初回はキャッシュのみ更新してスキップ（古い地震の再表示防止）
    _lastEqId = result.id
    _eqCache = { data: { eq: result }, time: Date.now() }
    return c.json({ eq: null })
  }
  result.isNew = result.id !== _lastEqId
  if (result.id !== _lastEqId) { _lastEqId = result.id; maybePushEarthquake(result).catch(() => {}) }
  _eqCache = { data: { eq: result }, time: Date.now() }
  if (testActive && !(result.serious && result.isNew)) {
    return c.json({ eq: { ...testEntry!.eq, isNew: Date.now() - testEntry!.time < 5000 } })
  }
  return c.json({ eq: result })
})
app.post('/api/earthquake/test', async (c) => {
  const sessionId = getCookie(c, 'session')
  if (!sessionId || !c.env.DB) return c.json({ error: '権限がありません' }, 403)
  const adminUser = await c.env.DB.prepare(
    `SELECT u.id, u.school_id, sc.code as school_code FROM sessions s JOIN users u ON u.id = s.user_id
     JOIN schools sc ON sc.id = u.school_id AND sc.status = 'active'
     JOIN user_roles ur ON ur.user_id = u.id AND ur.role IN ('admin','sub_admin','teacher')
     WHERE s.id = ? AND s.expires_at > datetime("now") AND (u.is_active IS NULL OR u.is_active != 0)`
  ).bind(await hashSessionId(sessionId)).first<any>().catch(() => null)
  if (!adminUser) return c.json({ error: '権限がありません' }, 403)
  if (!rateLimit(`eqtest:${adminUser.id}`, 10, 60 * 60 * 1000)) return c.json({ error: RATE_LIMIT_ERROR }, 429)
  const body = await c.req.json().catch(() => ({}))
  await auditLog(c.env.DB, adminUser.id, 'earthquake_test', body.type === 'eew' ? 'eew' : 'info', '', { schoolId: adminUser.school_id || 1 })
  const testEq = {
    id: 'test-' + Date.now(), isTest: true, expiresAt: Date.now() + TEST_EQ_TTL_MS, isEew: body.type === 'eew', time: new Date().toISOString(),
    type: body.type === 'eew' ? '緊急地震速報（テスト）' : '地震情報（テスト）',
    magnitude: body.magnitude || 5.0, depth: body.depth || '10km',
    location: String(body.location || '埼玉県南部').slice(0, 50),
    maxScale: [10, 20, 30, 40, 45, 50, 55, 60, 70].includes(body.scale) ? body.scale : 60,
    scaleLabel: SCALE_LABELS[[10, 20, 30, 40, 45, 50, 55, 60, 70].includes(body.scale) ? body.scale : 60] || '6弱',
    isNew: true, serious: true,
    irumaScale: [10, 20, 30, 40, 45, 50, 55, 60, 70].includes(body.irumaScale) ? body.irumaScale : 50,
    irumaScaleLabel: String(body.irumaLabel || '5強').slice(0, 10),
    tsunamiText: String(body.tsunami || '津波の心配はありません').slice(0, 100)
  }
  _testEqBySchool.set(adminUser.school_code || 'jochu', { eq: testEq, time: Date.now() })
  pushEarthquakeAlert(testEq, c.env.DB, adminUser.school_id || 1).catch(() => {})
  return c.json({ eq: testEq })
})

// ウェザーニュース現在天気（サーバープロキシ）
const _wnCache = new Map<string, { data: any; time: number }>()
const WN_ICONS: Record<string, string> = {'100':'☀️','101':'🌤','110':'⛅','200':'☁️','201':'☁️','202':'☁️','210':'🌤','211':'🌤','212':'🌤','300':'🌧','301':'🌧','302':'🌧','303':'🌧','304':'🌧','306':'🌧','308':'🌧','311':'🌧','313':'🌧','314':'🌧','400':'❄️','401':'❄️','402':'❄️','403':'❄️'}
const WN_LABELS: Record<string, string> = {'100':'快晴','101':'晴れ','110':'薄曇り','200':'曇り','201':'曇り','202':'曇り','210':'晴れ','211':'晴れ','212':'晴れ','300':'雨','301':'雨','302':'雨','303':'雨','304':'雨','306':'雨','308':'雨','311':'雨','313':'雨','314':'雨','400':'雪','401':'雪','402':'雪','403':'雪'}
app.get('/api/weather/wn', async (c) => {
  const wnSchoolCode = String(c.req.query('school') || 'jochu').trim().toLowerCase()
  const wnHit = _wnCache.get(wnSchoolCode)
  if (wnHit && Date.now() - wnHit.time < 120000) return c.json(wnHit.data)
  const wnSchool = c.env.DB ? await getSchoolByCode(c.env.DB, wnSchoolCode).catch(() => null) : null
  const wnLat = wnSchool?.latitude ?? 35.8397
  const wnLon = wnSchool?.longitude ?? 139.3912
  try {
    const resp = await fetch(`http://weathernews.jp/api/weather.cgi?slat=${wnLat}&slon=${wnLon}&langid=ja`, { signal: AbortSignal.timeout(5000) })
    const xml = await resp.text()
    const g = (s: string) => { const m = xml.match(new RegExp('<' + s + '>([^<]+)</' + s + '>')); return m ? m[1].trim() : '' }
    const tempC = Math.round(parseFloat(g('temperature')))
    const humidity = parseInt(g('humidity')) || 0
    const icon = g('weathericon')
    const precip = parseFloat(g('precip')) || 0
    const precipMm = Math.round(precip * 10) / 10
    const maxTemp = parseInt(g('max_temp')) || 0
    const minTemp = parseInt(g('min_temp')) || 0
    const result = {
      temperature: tempC, humidity, weather_code: icon, precipitation: precipMm,
      max_temp: maxTemp, min_temp: minTemp,
      weather_emoji: WN_ICONS[icon] || '☀️', weather_label: WN_LABELS[icon] || '',
      source: 'ウェザーニュース'
    }
    _wnCache.set(wnSchoolCode, { data: result, time: Date.now() })
    return c.json(result)
  } catch {
    return c.json({ error: '天気情報の取得に失敗しました' }, 502)
  }
})

// 天気予報API（埼玉県南部）
const WEATHER_CODES: Record<string, string> = {'100':'☀️','101':'☀️','110':'⛅','200':'☁️','201':'☁️','202':'☁️','210':'🌤','211':'🌤','212':'🌤','300':'🌧','301':'🌧','302':'🌧','303':'🌧','304':'🌧','306':'🌧','308':'🌧','311':'🌧','313':'🌧','314':'🌧','400':'❄️','401':'❄️','402':'❄️','403':'❄️'}
const _forecastCache = new Map<string, { data: any; time: number }>()
app.get('/api/weather/forecast', async (c) => {
  const fcSchoolCode = String(c.req.query('school') || 'jochu').trim().toLowerCase()
  const fcHit = _forecastCache.get(fcSchoolCode)
  if (fcHit && Date.now() - fcHit.time < 300000) return c.json(fcHit.data)
  const fcSchool = c.env.DB ? await getSchoolByCode(c.env.DB, fcSchoolCode).catch(() => null) : null
  const fcPref = fcSchool?.jma_pref_code || '110000'
  const fcArea = fcSchool?.jma_area_code || '110010'
  try {
    const resp = await fetch(`https://www.jma.go.jp/bosai/forecast/data/forecast/${fcPref}.json`, { signal: AbortSignal.timeout(5000) })
    if (!resp.ok) return c.json({ error: '天気予報の取得に失敗しました' }, 500)
    const data = await resp.json() as any[]
    const result: any[] = []
    for (const report of data || []) {
      const ts1 = report?.timeSeries?.[0]
      const ts2 = report?.timeSeries?.[1]
      const ts3 = report?.timeSeries?.[2]
      const areaSouth = ts1?.areas?.find((a: any) => a.area?.code === fcArea)
      const popSouth = ts2?.areas?.find((a: any) => a.area?.code === fcArea)
      const tempArea = ts3?.areas?.[0]
      if (areaSouth && ts1?.timeDefines) {
        result.push({
          date: ts1.timeDefines[0],
          weather: (WEATHER_CODES[areaSouth.weatherCodes?.[0]] || '') + (areaSouth.weathers?.[0] || ''),
          weatherTomorrow: (WEATHER_CODES[areaSouth.weatherCodes?.[1]] || '') + (areaSouth.weathers?.[1] || ''),
          wind: areaSouth.winds?.[0] || '',
          windTomorrow: areaSouth.winds?.[1] || '',
          pops: (popSouth?.pops || []).slice(0, 4),
          temps: tempArea?.temps ? { today: tempArea.temps[0], tonight: tempArea.temps[1], tomorrow: tempArea.temps[2], tomorrowNight: tempArea.temps[3] } : null,
          publishingOffice: report.publishingOffice,
          reportDatetime: report.reportDatetime
        })
      }
    }
    _forecastCache.set(fcSchoolCode, { data: { forecasts: result }, time: Date.now() })
    return c.json({ forecasts: result })
  } catch { return c.json({ error: '天気予報の取得に失敗しました' }, 500) }
})

const distDir = process.cwd() + '/dist'
app.use('/static/*', async (c, next) => {
  await next()
  // ?v=付きは版管理済みなので長期キャッシュ可。無しは1日。
  const versioned = new URL(c.req.url).searchParams.has('v')
  c.header('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=86400')
})
app.use('/static/*', serveStatic({ root: distDir }))
app.use('/icons/*', async (c, next) => { await next(); c.header('Cache-Control', 'public, max-age=604800') })
app.use('/icons/*', serveStatic({ root: distDir }))
app.use('/sw.js', async (c, next) => { await next(); c.header('Cache-Control', 'no-cache') })
app.use('/sw.js', serveStatic({ path: distDir + '/sw.js' }))
app.use('/manifest.json', async (c, next) => { await next(); c.header('Cache-Control', 'public, max-age=86400') })
app.use('/manifest.json', serveStatic({ path: distDir + '/manifest.json' }))

const indexHtml = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>部活動黒板</title>
  <meta name="theme-color" content="#2d6a4f">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <link rel="manifest" href="/manifest.json">
  <link rel="apple-touch-icon" href="/icons/icon-192.png">
  <link rel="icon" href="/icons/icon-192.png" type="image/png">
  <link rel="stylesheet" href="/static/tailwind-compiled.css?v=9">
  <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
  <link rel="stylesheet" href="/static/style.css?v=24">
</head>
<body class="bg-gray-100 text-gray-800 font-sans">

  <div id="login-screen" aria-busy="true" class="fixed inset-0 z-50 flex items-center justify-center bg-gradient-to-br from-green-800 via-green-600 to-teal-700">
  <div class="w-full max-w-md px-6">
    <div class="text-center mb-8">
      <div class="inline-flex items-center justify-center w-20 h-20 rounded-full bg-white/20 mb-4">
        <i class="fas fa-chalkboard text-white text-4xl"></i>
      </div>
      <h1 id="login-title" class="text-3xl font-bold text-white">部活動黒板</h1>
      <p id="login-subtitle" class="text-green-200 mt-1 text-sm">上中生のための情報共有プラットフォーム</p>
    </div>
    <div id="auth-loading" role="status" aria-live="polite" class="auth-loading-card">
      <div class="auth-spinner" aria-hidden="true"></div>
      <p class="auth-loading-text">ログイン状態を確認中です…</p>
      <noscript><p class="auth-loading-note">このアプリを使うにはJavaScriptを有効にしてください。</p></noscript>
    </div>
    <div id="login-card" class="hidden bg-white rounded-2xl shadow-2xl p-8">
      <h2 class="text-xl font-bold text-gray-700 mb-6 text-center">ログイン</h2>
      <div id="login-error" class="hidden mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm"></div>
      <div class="space-y-4">
        <div>
          <label for="login-username" class="block text-sm font-medium text-gray-600 mb-1">ログインID</label>
          <input id="login-username" type="text" placeholder="例：24101 / T001" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="login-username-help"
            class="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-green-500 text-sm">
          <p id="login-username-help" class="login-help">学校から配られたログインID、または登録したユーザー名を入力してください。</p>
        </div>
        <div>
          <label for="login-password" class="block text-sm font-medium text-gray-600 mb-1">パスワード</label>
          <input id="login-password" type="password" placeholder="パスワードを入力" autocomplete="current-password"
            class="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-green-500 text-sm"
            onkeydown="if(event.key==='Enter')doLogin()">
        </div>
        <button onclick="doLogin()" class="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-semibold rounded-xl transition shadow-lg mt-2">
          <i class="fas fa-sign-in-alt mr-2"></i>ログイン
        </button>
      </div>
      <p class="login-help login-forgot">パスワードを忘れた場合は、先生または管理者に連絡してください。</p>
      <div class="mt-4 text-center">
        <button onclick="showRegisterModal()" class="text-green-500 text-sm hover:underline">
          <i class="fas fa-user-plus mr-1"></i>新規登録（招待コードをお持ちの方）
        </button>
      </div>
      <details class="login-init-details">
        <summary>管理者の方へ</summary>
        <div class="text-center">
          <button onclick="showInitForm()" class="login-init-button">
            <i class="fas fa-cog mr-1"></i>初期管理者設定
          </button>
        </div>
      </details>
    </div>
  </div>
</div>

<div id="setup-modal" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
  <div class="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
    <div class="text-center mb-6">
      <div class="inline-flex items-center justify-center w-14 h-14 rounded-full bg-green-100 mb-3">
        <i class="fas fa-user-cog text-green-600 text-2xl"></i>
      </div>
      <h2 class="text-xl font-bold text-gray-800">初回設定</h2>
      <p class="text-gray-500 text-sm mt-1">基本情報を設定してください</p>
    </div>
    <div id="setup-form-container"></div>
      <button onclick="submitSetup()" class="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-semibold rounded-xl transition mt-4">
      <i class="fas fa-check mr-2"></i>設定を完了する
    </button>
  </div>
</div>

<div id="register-modal" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-black/60">
  <div class="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-sm mx-4">
    <h2 class="text-xl font-bold mb-4 text-center">新規登録</h2>
    <div id="register-error" class="hidden mb-3 p-2 bg-red-50 text-red-600 text-sm rounded-lg"></div>
    <div class="space-y-3">
      <input id="reg-token" type="text" placeholder="招待コード" autocomplete="off" autocapitalize="characters" spellcheck="false" class="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
      <input id="reg-username" type="text" placeholder="ログインID（好きな英数字）" autocomplete="username" autocapitalize="none" spellcheck="false" class="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
      <input id="reg-password" type="password" placeholder="パスワード（8文字以上）" minlength="8" autocomplete="new-password" class="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
      <p class="text-xs text-gray-500">ログインIDは後から変更できません。パスワードは8文字以上で、初回ログイン時に変更が必要です。</p>
      <button onclick="doRegister()" class="w-full py-2 bg-green-600 text-white rounded-xl font-semibold text-sm">登録</button>
      <button onclick="hideRegisterModal()" class="w-full py-2 border border-gray-300 text-gray-600 rounded-xl text-sm">キャンセル</button>
    </div>
  </div>
</div>

<div id="init-modal" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-black/60">
  <div class="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-sm mx-4">
    <h2 class="text-xl font-bold mb-4 text-center">初期管理者設定</h2>
    <p class="text-sm text-gray-500 mb-4 text-center">初回のみ管理者アカウントを作成できます</p>
    <div id="init-error" class="hidden mb-3 p-2 bg-red-50 text-red-600 text-sm rounded-lg"></div>
    <div class="space-y-3">
      <input id="init-username" type="text" placeholder="管理者ユーザー名" class="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
      <input id="init-password" type="password" placeholder="パスワード（8文字以上）" minlength="8" autocomplete="new-password" class="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
      <p class="text-xs text-gray-500">パスワードは8文字以上で入力してください。</p>
      <button onclick="doInit()" class="w-full py-2 bg-green-600 text-white rounded-xl font-semibold text-sm">作成</button>
      <button onclick="hideInitModal()" class="w-full py-2 border border-gray-300 text-gray-600 rounded-xl text-sm">キャンセル</button>
    </div>
  </div>
</div>

<div id="app" class="hidden flex flex-col h-screen max-h-screen overflow-hidden">
<div id="info-bar" class="flex-none">
  <div id="disaster-bar" class="flex items-center gap-2 overflow-hidden">
    <i class="fas fa-shield-alt flex-none"></i>
    <div class="overflow-hidden whitespace-nowrap flex-1">
      <span id="disaster-text">防災情報: 現在警報はありません</span>
    </div>
  </div>
  <div id="earthquake-bar" class="hidden bg-red-600 text-white text-sm py-2 px-3 flex items-center gap-3 overflow-hidden animate-pulse">
    <i class="fas fa-exclamation-triangle flex-none text-lg"></i>
    <div class="flex-1 overflow-hidden whitespace-nowrap">
      <span id="earthquake-text"></span>
    </div>
    <button id="earthquake-close" onclick="closeEqBar()" aria-label="地震表示を閉じる" title="閉じる" style="flex:none;background:rgba(255,255,255,.2);border:none;color:#fff;border-radius:8px;min-width:40px;height:40px;font-size:16px;cursor:pointer">✕</button>
  </div>
  <div id="wbgt-bar" class="flex items-center gap-2 overflow-hidden" onclick="showWeatherModal()" style="cursor:pointer" title="天気の詳細を見る">
    <i class="fas fa-thermometer-half flex-none"></i>
    <div class="overflow-hidden whitespace-nowrap flex-1">
      <span id="wbgt-text">気象情報を取得中...</span>
    </div>
  </div>
</div>
  <header class="bg-gradient-to-r from-teal-800 to-green-700 text-white px-4 py-2 flex items-center gap-3 flex-none shadow-md">
    <div class="flex items-center gap-2 flex-1 min-w-0">
      <div class="w-8 h-8 rounded-full bg-blue-500 flex items-center justify-center text-lg flex-none">
        <i class="fas fa-chalkboard"></i>
      </div>
      <div class="min-w-0">
        <h1 id="header-title" class="header-title">部活動黒板</h1>
        <span id="digital-clock" class="header-clock"></span>
      </div>
    </div>
    <div class="header-meta-wrap">
      <span id="header-meta" class="header-meta"></span>
      <span id="header-unread" class="header-unread">未読なし</span>
      <span id="system-status-badge" class="hidden" style="display:none" title="システム状態確認中..."><span class="status-dot w-2 h-2 rounded-full bg-gray-400 inline-block"></span></span>
      <span id="header-name" class="header-name">-</span>
    </div>
  </header>
  <div id="tab-content" class="flex-1 overflow-y-auto"></div>
  <nav id="bottom-nav" class="flex-none bg-white border-t border-gray-200 shadow-lg z-30">
    <div id="nav-tabs" class="flex justify-around items-center py-1 overflow-x-auto"></div>
  </nav>
</div>

<div id="notif-panel" class="hidden fixed inset-0 z-40 bg-black/50" onclick="hideNotificationPanel()">
  <div class="absolute right-0 top-0 bottom-0 w-80 max-w-[85vw] bg-white shadow-2xl" onclick="event.stopPropagation()">
    <div class="flex items-center justify-between p-4 border-b">
      <h3 class="font-bold text-gray-800">通知</h3>
      <button onclick="hideNotificationPanel()" class="p-2 hover:bg-gray-100 rounded-full text-gray-500"><i class="fas fa-times"></i></button>
    </div>
    <div id="notif-list" class="flex-1 overflow-y-auto p-2 space-y-2"></div>
  </div>
</div>

<div id="modal-overlay" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
  <div id="modal-box" class="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col">
    <div class="flex items-center justify-between p-4 border-b">
      <h3 id="modal-title" class="text-lg font-bold text-gray-800"></h3>
      <button onclick="closeModal()" class="p-2 hover:bg-gray-100 rounded-full text-gray-500"><i class="fas fa-times"></i></button>
    </div>
    <div id="modal-body" class="flex-1 overflow-y-auto p-4"></div>
    <div id="modal-footer" class="p-4 border-t flex gap-2 justify-end"></div>
  </div>
</div>

<div id="toast-container" class="fixed top-4 right-4 z-[100] space-y-2 pointer-events-none"></div>

<script src="/static/app.js?v=89"></script>
</body>
</html>`

app.get('*', async (c) => {
  const url = new URL(c.req.url)
  if (url.pathname.startsWith('/api/')) {
    return c.json({ error: '見つかりませんでした' }, 404)
  }
  // ログイン済みで他校のURLを開いたら、自校の入口へ戻す（他校画面は出さない）
  const m = url.pathname.match(/^\/s\/([a-z0-9-]+)/i)
  if (m && c.env.DB && getCookie(c, 'session')) {
    const sessionUser = await getAuthUser(c).catch(() => null)
    if (sessionUser && (sessionUser.school_code || 'jochu') !== m[1].toLowerCase()) {
      return c.redirect('/s/' + (sessionUser.school_code || 'jochu'))
    }
  }
  c.header('Cache-Control', 'no-cache')
  return c.html(indexHtml)
})

export default app
