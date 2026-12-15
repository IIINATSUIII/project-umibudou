import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { store, USE_POSTGRES } from '@/lib/dataStore'
import { DataStoreConflictError } from '@/lib/dataStoreErrors'
import type { QuestionnaireData, RosterEntry } from '@/types'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import { getRosterForList } from '@/lib/listReads'
import { randomUUID } from 'crypto'
import { getQrError, isReservationActive } from '@/lib/questionnaireToken'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'
import { cancelRosterVisitInLock, hasConfirmedCustomer, recordCheckinVisitInLock } from '@/lib/visitCount'

export const dynamic = 'force-dynamic'

/** 通信断などで当日記録できなかった案件を翌日以降に復旧できる最大遡及日数（Issue #125）。 */
const RECOVERY_MAX_DAYS = 30

function daysBetweenYmd(olderYmd: string, newerYmd: string): number {
  const older = new Date(`${olderYmd}T00:00:00Z`).getTime()
  const newer = new Date(`${newerYmd}T00:00:00Z`).getTime()
  return Math.floor((newer - older) / 86_400_000)
}

function ageAt(birthDate: string, date: string): number {
  const birth = new Date(`${birthDate}T00:00:00+09:00`)
  const on = new Date(`${date}T00:00:00+09:00`)
  let age = on.getFullYear() - birth.getFullYear()
  const beforeBirthday = on.getMonth() < birth.getMonth() ||
    (on.getMonth() === birth.getMonth() && on.getDate() < birth.getDate())
  if (beforeBirthday) age--
  return Math.max(0, age)
}

/** GET /api/roster — 名簿一覧（スタッフ専用） */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'roster.read')
  if (!auth.ok) return auth.response

  // 予約一覧が30秒ごとに読むため、Sheetsでは短期キャッシュを通す（書込で無効化される）
  return staffJson(await getRosterForList())
}

/** POST /api/roster — 問診・予約・顧客を名簿へ追加（スタッフ専用） */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'roster.write')
  if (!auth.ok) return auth.response

  try {
    const body = await req.json() as {
      questionnaireId?: string
      qrToken?: string
      method?: RosterEntry['checkInMethod']
      /** 通信断などで当日記録できなかった案件を翌日以降に手動復旧する場合のみ true（Issue #125） */
      recovery?: boolean
    }
    const questionnaireId = String(body.questionnaireId ?? '')
    if (body.method !== 'QR読取' && body.method !== '手動照合') {
      return staffJson({ error: '受付方法が不正です' }, { status: 400 })
    }
    const method = body.method
    const recovery = body.recovery === true
    if (recovery && method !== '手動照合') {
      return staffJson({ error: '日付をまたぐ復旧受付は手動照合でのみ実行できます。' }, { status: 400 })
    }
    const result = await withStoreWriteLock(async () => {
      const [questionnaires, reservations, roster] = await Promise.all([
        store.getQuestionnaires(), store.getReservations(), store.getRoster(),
      ])
      // 名簿追加＝当日受付。本人確認済みの顧客に紐付く票なら来店回数を1回だけ加算する（Issue #96）。
      // JSON・Sheetsはここで読んだ問診・予約・名簿を渡し、読み直すのは顧客だけにする（Sheetsの読取枠、Issue #68）。
      const countVisit = (id: string, rosterAfter: RosterEntry[]) => USE_POSTGRES && store.recordCheckinVisit
        ? store.recordCheckinVisit(id)
        : recordCheckinVisitInLock(store, id, { questionnaires, reservations, roster: rosterAfter })
      const q = questionnaires.find((item) => item.id === questionnaireId) as QuestionnaireData | undefined
      if (!q) return { error: '問診情報が見つかりません' }
      if (!isActiveParticipantQuestionnaire(q)) {
        return { error: 'この問診票は参加者交代または一部キャンセルにより枠外となっているため受付できません。' }
      }
      const existing = roster.find((item) => item.questionnaireId === q.id)
      if (method === 'QR読取') {
        if (!body.qrToken || body.qrToken !== q.qrToken) return { error: 'QRコードが無効です' }
        // 名簿に追加済みの問診は、QRが使用済み・期限切れでも下の「追加済み」の処理へ進める。
        // 名簿追加のあとで来店の加算だけ失敗したとき、同じQRの再操作で加算を収束させるため。
        const qrError = existing ? null : getQrError(q)
        if (qrError === 'QR_USED') return { error: 'MSG-22：このQRコードは受付済みです。' }
        if (qrError) return { error: 'MSG-10：QRコードの有効期限が切れています。' }
      }
      const reservation = reservations.find((item) => item.id === q.reservationId)
      if (!reservation) return { error: '予約情報が見つかりません' }
      if (!isReservationActive(reservation)) return { error: '予約情報が無効です' }
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
      if (recovery) {
        if (reservation.diveDate > today) {
          return { error: '未来日の予約は復旧受付できません。' }
        }
        if (daysBetweenYmd(reservation.diveDate, today) > RECOVERY_MAX_DAYS) {
          return { error: `復旧受付できる期間（過去${RECOVERY_MAX_DAYS}日以内）を超えています。` }
        }
      } else if (reservation.diveDate !== today) {
        return { error: '本日の予約ではないため受付できません。' }
      }
      if (existing) {
        if (existing.visitCancelled) {
          return { error: 'この問診票は海況中止（来店対象外）として処理済みのため再受付できません。' }
        }
        if (!q.qrUsed) await store.updateQuestionnaire(q.id, { qrUsed: true })
        // 前回の加算が途中で失敗していても、再操作で1回だけ加算して収束させる。
        return { ok: true, entry: existing, alreadyExists: true, ...(recovery ? { recovered: true } : {}), visit: await countVisit(q.id, roster) }
      }
      if (q.checkinHoldReason?.trim()) {
        return { error: '受付保留中のため名簿へ追加できません。保留を解除してから受付してください。' }
      }
      if (q.agreeRisk !== true || q.agreeMedical !== true) {
        return { error: '必要な問診・同意が確認できないため受付できません。保留として対応してください。' }
      }
      // 氏名・電話の一致だけでは別人を紐付けるおそれがあるため、本人確認済みの顧客IDだけを使う。
      const customerId = hasConfirmedCustomer(q) ? q.customerId ?? '' : ''
      const entry: RosterEntry = {
        id: `L-${randomUUID()}`,
        diveDate: reservation.diveDate, reservationId: reservation.id, questionnaireId: q.id, customerId,
        name: `${q.lastName} ${q.firstName}`, nameKana: `${q.lastNameKana} ${q.firstNameKana}`, birthDate: q.birthDate,
        age: ageAt(q.birthDate, reservation.diveDate), gender: q.gender, address: q.address, phone: q.phone,
        emergencyContact: `${q.emergencyName}（${q.emergencyRelation}）`, emergencyPhone: q.emergencyPhone,
        course: reservation.courseName, staffName: reservation.staffName || '', checkedInAt: new Date().toISOString(),
        checkInMethod: recovery ? '手動復旧' : method,
      }
      const savedEntry = await store.addRoster(entry)
      // 手動照合でも名簿に追加された問診は再受付不可とする。
      if (!q.qrUsed) await store.updateQuestionnaire(q.id, { qrUsed: true })
      const saved = savedEntry ?? entry
      return { ok: true, entry: saved, ...(recovery ? { recovered: true } : {}), visit: await countVisit(q.id, [...roster, saved]) }
    })
    if (result.error) {
      const errorMessage = result.error
      const status =
        errorMessage.includes('MSG-22') ||
        errorMessage.includes('本日の予約') ||
        errorMessage.includes('未来日の予約') ||
        errorMessage.includes('復旧受付できる期間') ||
        errorMessage.includes('受付保留中') ||
        errorMessage.includes('必要な問診・同意') ||
        errorMessage.includes('枠外となっているため受付できません') ||
        errorMessage.includes('海況中止（来店対象外）として処理済み')
          ? 409
        : errorMessage.includes('問診情報') || errorMessage.includes('予約情報')
          ? 404
          : 400
      return staffJson({ error: errorMessage }, { status })
    }
    return staffJson(result)
  } catch (err) {
    console.error('[POST /api/roster]', err)
    return staffJson({ error: '名簿への追加に失敗しました' }, { status: 500 })
  }
}

/** PATCH /api/roster — 受付後の海況中止等による来店回数取り消し・除外（スタッフ専用・Issue #177） */
export async function PATCH(req: NextRequest) {
  const auth = await requirePermission(req, 'roster.write')
  if (!auth.ok) return auth.response

  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: '入力形式が不正です' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const id = typeof values.id === 'string' ? values.id.trim() : ''
    const action = values.action
    const reason = typeof values.reason === 'string' ? values.reason.trim() : ''
    if (!id) return staffJson({ error: '名簿IDを指定してください' }, { status: 400 })
    if (action !== 'cancel_visit') {
      return staffJson({ error: '操作種別が不正です' }, { status: 400 })
    }
    if (reason.length > 200) {
      return staffJson({ error: '理由は200文字以内で入力してください' }, { status: 400 })
    }

    const result = store.cancelRosterVisit
      ? await store.cancelRosterVisit(id, reason)
      : await withStoreWriteLock(() => cancelRosterVisitInLock(store, id, reason))

    if (result.status === 'not_found') {
      return staffJson({ error: '対象の名簿が見つかりません' }, { status: 404 })
    }
    return staffJson({
      ok: true,
      status: result.status,
      visitReverted: result.visitReverted,
      entry: result.entry,
    })
  } catch (err) {
    console.error('[PATCH /api/roster]', err)
    if (err instanceof DataStoreConflictError) {
      return staffJson({ error: '他の更新と競合しました。少し待ってから再度お試しください。' }, { status: 409 })
    }
    if (err instanceof StoreBusyError) {
      return staffJson({ error: '保存処理中です。時間をおいて再度お試しください。' }, { status: 503 })
    }
    return staffJson({ error: '来店取り消しの保存に失敗しました' }, { status: 500 })
  }
}
