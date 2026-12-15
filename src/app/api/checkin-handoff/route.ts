import { NextRequest } from 'next/server'
import { store } from '@/lib/dataStore'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { getQuestionnairesForList, getReservationsForList, getRosterForList } from '@/lib/listReads'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'
import { getQrError } from '@/lib/questionnaireToken'
import { cachedRead } from '@/lib/readCache'
import { isConfirmedReservationStatus } from '@/lib/reservationStatus'
import { dismissCheckinHandoff, enqueueCheckinHandoff, isSheetsStore, listCheckinHandoffs } from '@/lib/checkinHandoffStore'
import type { QuestionnaireData, Reservation } from '@/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const response = (body: unknown, status = 200) => staffJson(body, { status })
async function authorize(req: NextRequest, mutation = false) {
  const auth = await requirePermission(req, mutation ? 'questionnaires.write' : 'questionnaires.read')
  if (!auth.ok) return auth.response
  if (mutation && req.headers.get('origin') !== req.nextUrl.origin) return response({ error: '同じサイトから操作してください。' }, 403)
  return null
}
function available(q: QuestionnaireData, reservations: Reservation[]) {
  const reservation = reservations.find(r => r.id === q.reservationId)
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  return q.submissionState !== 'pending' && isActiveParticipantQuestionnaire(q) && reservation &&
    isConfirmedReservationStatus(reservation.status) && reservation.diveDate === today
}

async function readInbox(allowStaleOnRateLimit = true) {
  const readOptions = { allowStaleOnRateLimit }
  const pending = await listCheckinHandoffs(readOptions)
  if (pending.length === 0) return []
  const [questionnaires, reservations, roster] = await Promise.all([
    getQuestionnairesForList(readOptions), getReservationsForList(readOptions), getRosterForList(readOptions),
  ])
  const rosteredIds = new Set(roster.map(entry => entry.questionnaireId))
  return pending.flatMap(item => {
    const q = questionnaires.find(q => q.id === item.questionnaireId)
    if (!q || rosteredIds.has(q.id) || !available(q, reservations) || getQrError({ ...q, qrUsed: false })) return []
    return [{
      id: item.id,
      questionnaireId: q.id,
      name: `${q.lastName} ${q.firstName}`,
      createdAt: item.createdAt,
      ...(q.checkinHoldReason?.trim() ? { held: true } : {}),
      ...(q.qrUsed ? { manual: true } : {}),
    }]
  })
}

export async function GET(req: NextRequest) {
  const denied = await authorize(req)
  if (denied) return denied
  try {
    const sheets = isSheetsStore()
    if (req.nextUrl.searchParams.get('summary') === '1') {
      // ナビだけの取得はSheetsの共有読取枠を抑え、同一プロセス内で件数だけ共有する。
      const readCount = async () => (await readInbox(false)).length
      const count = sheets
        ? await cachedRead('CHECKIN_HANDOFF_COUNT', readCount, { maxAgeMs: 30_000, allowStaleOnRateLimit: false })
        : await readCount()
      return response({ count, pollIntervalMs: sheets ? 120_000 : 30_000 })
    }
    return response({ items: await readInbox(), pollIntervalMs: sheets ? 15_000 : 5000 })
  } catch {
    return response({ error: '受付待ちを取得できませんでした。' }, 503)
  }
}

export async function POST(req: NextRequest) {
  const denied = await authorize(req, true)
  if (denied) return denied
  let body: { qrToken?: unknown }
  try { body = await req.json() } catch { return response({ error: '送信内容が不正です。' }, 400) }
  if (!body || typeof body.qrToken !== 'string' || body.qrToken.length < 20 || body.qrToken.length > 128) return response({ error: '受付QRを読み取ってください。' }, 400)
  try {
    const [questionnaires, reservations, roster] = await Promise.all([
      store.getQuestionnaires(), store.getReservations(), store.getRoster(),
    ])
    const q = questionnaires.find(q => q.qrToken === body.qrToken)
    if (!q || getQrError(q) || !available(q, reservations) || roster.some(entry => entry.questionnaireId === q.id)) {
      return response({ error: 'このQRは受付できません。当日分・期限・受付済み状態をPCで確認してください。' }, 400)
    }
    await enqueueCheckinHandoff(q.id, q.qrExpiresAt!)
    return response({ name: `${q.lastName} ${q.firstName}` })
  } catch {
    return response({ error: 'PCへ送信できませんでした。再度お試しください。' }, 503)
  }
}

export async function DELETE(req: NextRequest) {
  const denied = await authorize(req, true)
  if (denied) return denied
  let body: { id?: unknown }
  try { body = await req.json() } catch { return response({ error: '送信内容が不正です。' }, 400) }
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.id)) return response({ error: '受付待ちIDが不正です。' }, 400)
  try {
    await dismissCheckinHandoff(body.id)
    return response({ ok: true })
  } catch {
    return response({ error: '受付待ちを更新できませんでした。' }, 503)
  }
}
