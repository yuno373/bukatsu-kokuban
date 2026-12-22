import webpush from 'web-push'

// Web Push 共通処理。
// 以前は各ルートが個別に sendNotification を呼んでいて、TTL・urgency 未指定、
// 失効購読（404/410）の掃除も場所によって有無が違った。
// 特に VAPID 鍵が変わった購読はプッシュサービスが 403 を返すが掃除されず、
// 「許可済みなのに永遠に届かない」状態が残っていた。ここで一本化する。

let vapidReady = false
export function ensureVapid(): boolean {
  if (vapidReady) return true
  const pub = process.env.VAPID_PUBLIC_KEY || ''
  const priv = process.env.VAPID_PRIVATE_KEY || ''
  const subject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
  if (!pub || !priv) return false
  try {
    webpush.setVapidDetails(subject, pub, priv)
    vapidReady = true
    return true
  } catch (e) {
    console.error('[push] VAPID設定エラー', e)
    return false
  }
}

export function parseSubs(raw: any): any[] {
  if (!raw) return []
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    return arr.filter((s: any) => s && typeof s.endpoint === 'string' && s.endpoint.startsWith('https://'))
  } catch {
    return []
  }
}

// ペイロードの種類に応じた TTL（秒）と urgency。
// - urgency 'high': 端末がスリープ／省電力（Doze）でも起こして届ける。防災・メッセージ向け。
// - TTL: 端末がオフラインの間プッシュサービスが保持する時間。
//   地震速報は古くなると意味がないので短く、通常連絡は翌日まで残す。
export function pushOptionsForPayload(payload: string): { TTL: number; urgency: 'high' | 'normal' | 'low' } {
  let type = ''
  let level = ''
  try {
    const p = JSON.parse(payload)
    type = String(p.type || '')
    level = String(p.level || '')
  } catch {}
  if (level === 'emergency' || type === 'disaster') return { TTL: 60 * 60, urgency: 'high' }
  if (type === 'message' || type.startsWith('message:') || type.startsWith('consultation') || type === 'staff_notice' || type === 'important') {
    return { TTL: 24 * 60 * 60, urgency: 'high' }
  }
  return { TTL: 24 * 60 * 60, urgency: 'normal' }
}

export interface PushResult { sent: number; failed: number; removed: number; total: number }

// notification_settings の1行分（複数端末の購読配列）に送る。
// 404/410（失効）と 403（VAPID鍵不一致＝その購読では二度と届かない）はDBから掃除する。
// 掃除された端末は、次にアプリを開いたときクライアントが自動で再登録する。
export async function sendPushToRow(db: any, row: { user_id?: number; push_subscription?: any }, payload: string, onlyEndpoint?: string): Promise<PushResult> {
  const allSubs = parseSubs(row?.push_subscription)
  const subs = onlyEndpoint ? allSubs.filter((x: any) => x.endpoint === onlyEndpoint) : allSubs
  const result: PushResult = { sent: 0, failed: 0, removed: 0, total: subs.length }
  if (!subs.length || !ensureVapid()) return result
  const options = pushOptionsForPayload(payload)
  const kept: any[] = onlyEndpoint ? allSubs.filter((x: any) => x.endpoint !== onlyEndpoint) : []
  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, payload, options)
      result.sent++
      kept.push(sub)
    } catch (e: any) {
      const sc = e?.statusCode || e?.errors?.[0]?.statusCode
      if (sc === 404 || sc === 410 || sc === 403) {
        result.removed++
        console.warn(`[push] 購読を掃除 user=${row.user_id ?? '?'} status=${sc}`)
      } else {
        result.failed++
        console.warn(`[push] 送信失敗 user=${row.user_id ?? '?'} status=${sc ?? 'unknown'}`)
        kept.push(sub)
      }
    }
  }))
  if (result.removed > 0 && db && row.user_id != null) {
    const val = kept.length > 0 ? JSON.stringify(kept) : null
    try {
      await db.prepare('UPDATE notification_settings SET push_subscription = ? WHERE user_id = ?').bind(val, row.user_id).run()
    } catch {}
  }
  return result
}
