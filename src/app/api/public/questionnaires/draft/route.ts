import { loadQuestionnaireAccessScope, loadQuestionnairesForReservation } from '@/lib/publicAccessScope'
/**
 * 公開問診票のサーバー側一時保存・復元・破棄API（Issue #163）。
 *
 * - URLやアクセスログに再開コード・アクセストークンを残さないため、すべての操作を POST JSON で受け付ける。
 * - 一時保存は提出済み問診とは別ストアに保管し、提出数・受付・来店数に影響させない。
 * - 保存レスポンスには回答内容を含めず、再開コードと有効期限のみ返す。
 * - 復元・破棄は予約トークン（予約ID）と再開コードの両方が一致した場合のみ許可する。
 */

import { NextRequest, NextResponse } from 'next/server'
import { store } from '@/lib/dataStore'
import { findReservationByQuestionnaireToken } from '@/lib/questionnaireToken'
import { hasAllGuestQuestionnaires } from '@/lib/questionnaireCompletion'
import {
  computeDraftExpiry,
  deleteQuestionnaireDraft,
  DraftLimitExceededError,
  DraftStoreUnavailableError,
  isQuestionnaireDraftStep,
  maxDraftsForReservation,
  normalizeDraftResumeCode,
  restoreQuestionnaireDraft,
  sanitizeDraftFormData,
  saveQuestionnaireDraft,
} from '@/lib/questionnaireDraftStore'
import { StoreBusyError } from '@/lib/storeLock'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'
import { guestRateLimitResponse } from '@/lib/publicRateLimit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' }

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export async function POST(req: NextRequest) {
  const limited = await guestRateLimitResponse(req)
  if (limited) return limited
  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: 'リクエスト形式が不正です' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const values = body as Record<string, unknown>
    const action = stringValue(values.action)
    if (action !== 'save' && action !== 'restore' && action !== 'discard') {
      return NextResponse.json(
        { error: '操作種別が不正です' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const accessToken = stringValue(values.accessToken)
    const reservation = findReservationByQuestionnaireToken(
      (await loadQuestionnaireAccessScope(accessToken)).reservations,
      accessToken,
    )
    if (!reservation) {
      return NextResponse.json(
        { error: '問診URLが無効、または期限切れです' },
        { status: 404, headers: NO_STORE_HEADERS },
      )
    }

    if (action === 'save') {
      // この予約の問診だけを読む（全問診を読まない。判定は予約ごとなので結果は同じ）
      const questionnaires = await loadQuestionnairesForReservation(reservation.id)
      if (hasAllGuestQuestionnaires(reservation, questionnaires)) {
        return NextResponse.json(
          { error: '予約人数分の問診票はすでに提出されています' },
          { status: 409, headers: NO_STORE_HEADERS },
        )
      }

      if (!isQuestionnaireDraftStep(values.step)) {
        return NextResponse.json(
          { error: '保存できる入力位置ではありません' },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }

      const formData = sanitizeDraftFormData(values.form)
      if (!formData) {
        return NextResponse.json(
          { error: '保存する入力内容を確認してください' },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }

      const nowMs = Date.now()
      const expiresAt = computeDraftExpiry(reservation, nowMs)
      if (Date.parse(expiresAt) <= nowMs) {
        return NextResponse.json(
          { error: '問診票URLの有効期限が切れています' },
          { status: 410, headers: NO_STORE_HEADERS },
        )
      }

      const existingResumeCode = stringValue(values.resumeCode) || undefined
      const saved = await saveQuestionnaireDraft({
        reservationId: reservation.id,
        step: values.step,
        formData,
        expiresAt,
        existingResumeCode,
        maxDraftsPerReservation: maxDraftsForReservation(reservation.guestCount),
        nowMs,
      })

      return NextResponse.json(
        {
          ok: true,
          resumeCode: saved.resumeCode,
          expiresAt: saved.expiresAt,
          updatedAt: saved.updatedAt,
          rotated: saved.rotated,
        },
        { headers: NO_STORE_HEADERS },
      )
    }

    const resumeCode = stringValue(values.resumeCode)
    if (!normalizeDraftResumeCode(resumeCode)) {
      return NextResponse.json(
        { error: '再開コードの形式が正しくありません。表示された再開コードを入力してください。' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    if (action === 'restore') {
      const restored = await restoreQuestionnaireDraft(reservation.id, resumeCode)
      if (!restored) {
        return NextResponse.json(
          { error: '一時保存が見つからないか、有効期限が切れています。再開コードをご確認ください。' },
          { status: 404, headers: NO_STORE_HEADERS },
        )
      }
      return NextResponse.json(
        {
          ok: true,
          resumeCode: restored.resumeCode,
          step: restored.step,
          form: restored.formData,
          expiresAt: restored.expiresAt,
          updatedAt: restored.updatedAt,
        },
        { headers: NO_STORE_HEADERS },
      )
    }

    // action === 'discard'
    const discarded = await deleteQuestionnaireDraft(reservation.id, resumeCode)
    return NextResponse.json(
      { ok: true, discarded },
      { headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    if (err instanceof DraftStoreUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503, headers: NO_STORE_HEADERS })
    }
    if (err instanceof DraftLimitExceededError) {
      return NextResponse.json({ error: err.message }, { status: 429, headers: NO_STORE_HEADERS })
    }
    if (err instanceof StoreBusyError) {
      return NextResponse.json({ error: err.message }, { status: 503, headers: NO_STORE_HEADERS })
    }
    if (err instanceof RateLimitedError) {
      return NextResponse.json({ error: MSG.RATE_LIMITED }, { status: 503, headers: NO_STORE_HEADERS })
    }
    console.error('[POST /api/public/questionnaires/draft]', err)
    return NextResponse.json(
      { error: '一時保存の処理に失敗しました。時間をおいて再度お試しください。' },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
