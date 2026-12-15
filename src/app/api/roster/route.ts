import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { hasPermission } from '@/lib/permissions'
import { store, type RosterCheckinDecision, type RosterCheckinResult } from '@/lib/dataStore'
import { DataStoreConflictError, DataStoreError } from '@/lib/dataStoreErrors'
import type { RosterEntry } from '@/types'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import { getCustomersForList, getQuestionnairesForList, getRosterForList } from '@/lib/listReads'
import { attachDiveLevelToRoster } from '@/lib/diveLevel'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'
import { randomUUID } from 'crypto'
import { getQrError, isReservationActive } from '@/lib/questionnaireToken'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'
import { isConfirmedReservationStatus, isPendingReservationStatus } from '@/lib/reservationStatus'
import { cancelRosterVisitInLock, hasConfirmedCustomer, recordCheckinVisitInLock } from '@/lib/visitCount'

export const dynamic = 'force-dynamic'

/** 通信断などで当日記録できなかった案件を翌日以降に復旧できる最大遡及日数（Issue #125）。 */
const RECOVERY_MAX_DAYS = 30
const HANDOFF_RESERVATION_CHANGED = '確定済みの当日予約を確認できません。予約状況を確認してください。'
const RESERVATION_NOT_CONFIRMED = '予約が確定していないため受付できません。予約管理で確定してください。'
const RESERVATION_STATUS_UNAVAILABLE = 'この予約は確定済みではないため受付できません。予約状況を確認してください。'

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

  try {
    // 予約一覧が30秒ごとに読むため、Sheetsでは短期キャッシュを通す（書込で無効化される）
    const roster = await getRosterForList()
    if (req.nextUrl.searchParams.get('includeDiveLevel') !== '1') {
      return staffJson(roster)
    }
    const canReadQuestionnaires = hasPermission(auth.session, 'questionnaires.read')
    const canReadCustomers = hasPermission(auth.session, 'customers.read')
    const [questionnaires, customers] = await Promise.all([
      canReadQuestionnaires ? getQuestionnairesForList().catch(() => []) : Promise.resolve([]),
      canReadCustomers ? getCustomersForList().catch(() => []) : Promise.resolve([]),
    ])
    return staffJson(attachDiveLevelToRoster(roster, questionnaires, customers))
  } catch (err) {
    if (err instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    console.error('[GET /api/roster] failed')
    return staffJson({ error: '名簿の取得に失敗しました' }, { status: 500 })
  }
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
      source?: 'handoff'
      /** 通信断などで当日記録できなかった案件を翌日以降に手動復旧する場合のみ true（Issue #125） */
      recovery?: boolean
    }
    const questionnaireId = String(body.questionnaireId ?? '')
    if (body.method !== 'QR読取' && body.method !== '手動照合') {
      return staffJson({ error: '受付方法が不正です' }, { status: 400 })
    }
    const method = body.method
    const recovery = body.recovery === true
    const handoff = body.source === 'handoff'
    if (handoff && (method !== '手動照合' || recovery)) {
      return staffJson({ error: '受付待ちからの名簿追加は当日の手動照合でのみ実行できます。' }, { status: 400 })
    }
    if (recovery && method !== '手動照合') {
      return staffJson({ error: '日付をまたぐ復旧受付は手動照合でのみ実行できます。' }, { status: 400 })
    }
    const decide: RosterCheckinDecision = (q, reservation, existing) => {
      if (!q) return { error: '問診情報が見つかりません' }
      if (q.submissionState === 'pending') return { error: '問診票の提出が完了していないため受付できません。' }
      if (!isActiveParticipantQuestionnaire(q)) {
        return { error: 'この問診票は参加者交代または一部キャンセルにより枠外となっているため受付できません。' }
      }
      if (method === 'QR読取') {
        if (!body.qrToken || body.qrToken !== q.qrToken) return { error: 'QRコードが無効です' }
        // 名簿に追加済みの問診は、QRが使用済み・期限切れでも下の「追加済み」の処理へ進める。
        // 名簿追加のあとで来店の加算だけ失敗したとき、同じQRの再操作で加算を収束させるため。
        const qrError = existing ? null : getQrError(q)
        if (qrError === 'QR_USED') return { error: 'MSG-22：このQRコードは受付済みです。' }
        if (qrError) return { error: 'MSG-10：QRコードの有効期限が切れています。' }
      }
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
        return { entry: existing }
      }
      if (!isConfirmedReservationStatus(reservation.status)) {
        if (handoff) return { error: HANDOFF_RESERVATION_CHANGED }
        return {
          error: isPendingReservationStatus(reservation.status)
            ? RESERVATION_NOT_CONFIRMED
            : RESERVATION_STATUS_UNAVAILABLE,
        }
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
      return { entry }
    }

    let result: RosterCheckinResult
    if (store.checkInRoster) {
      result = await store.checkInRoster(questionnaireId, decide, { requireConfirmedReservation: handoff })
    } else {
      result = await withStoreWriteLock(async (): Promise<RosterCheckinResult> => {
        const [questionnaires, reservations, roster] = await Promise.all([
          store.getQuestionnaires(), store.getReservations(), store.getRoster(),
        ])
        const questionnaire = questionnaires.find((item) => item.id === questionnaireId)
        const reservation = reservations.find((item) => item.id === questionnaire?.reservationId)
        const existing = roster.find((item) => item.questionnaireId === questionnaireId)
        const decision = decide(questionnaire, reservation, existing)
        if ('error' in decision) return decision

        const saved = existing ?? (await store.addRoster(decision.entry)) ?? decision.entry
        if (!questionnaire?.qrUsed) await store.updateQuestionnaire(questionnaireId, { qrUsed: true })
        // 前回の加算が途中で失敗していても、再操作で1回だけ加算して収束させる。
        // 共有ロック内で読んだデータを再利用し、Sheetsの読取回数を抑える。
        const visit = await recordCheckinVisitInLock(store, questionnaireId, {
          questionnaires, reservations, roster: existing ? roster : [...roster, saved],
        })
        return { ok: true, entry: saved, ...(existing ? { alreadyExists: true } : {}), visit }
      })
    }
    if ('error' in result) {
      const errorMessage = result.error
      const status =
        errorMessage.includes('MSG-22') ||
        errorMessage === HANDOFF_RESERVATION_CHANGED ||
        errorMessage === RESERVATION_NOT_CONFIRMED ||
        errorMessage === RESERVATION_STATUS_UNAVAILABLE ||
        errorMessage.includes('提出が完了していない') ||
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
    return staffJson({ ...result, ...(recovery ? { recovered: true } : {}) })
  } catch (err) {
    if (err instanceof DataStoreError && err.code === 'reservation_not_confirmed') {
      return staffJson({ error: HANDOFF_RESERVATION_CHANGED }, { status: 409 })
    }
    if (err instanceof DataStoreError && err.code === 'checkin_questionnaire_changed') {
      return staffJson({ error: '問診票の状態が変更されました。受付待ちから開き直して確認してください。' }, { status: 409 })
    }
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
