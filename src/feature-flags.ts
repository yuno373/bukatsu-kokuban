// 学校ごとの機能オン/オフ。admin_settings に学校単位で保存する。
// 既定はオン（行が無い・'false'以外はオン）なので、既存校の見え方は変わらない。
import { cached, cacheInvalidate } from './cache'

export const PE_CHECKLIST_KEY = 'pe_checklist_enabled'

export async function isPEChecklistEnabled(db: any, schoolId: number): Promise<boolean> {
  try {
    return await cached(`feature:${schoolId}:${PE_CHECKLIST_KEY}`, 60_000, async () => {
      const row = await db.prepare(
        'SELECT value FROM admin_settings WHERE school_id = ? AND key = ?'
      ).bind(schoolId, PE_CHECKLIST_KEY).first<any>().catch(() => null)
      return !row || String(row.value) !== 'false'
    })
  } catch {
    return true
  }
}

export function invalidateFeatureFlags(schoolId: number) {
  cacheInvalidate(`feature:${schoolId}:`)
}
