/**
 * 公開問診から顧客台帳への反映：JSON保存方式（Issue #94）。
 * 実際の localStore（LOCAL_DATA_DIR の一時フォルダ）に保存して確認する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { Customer, QuestionnaireData, Reservation } from '@/types'
import { otherCustomer, reservationFor, taroForm } from './identityFixtures'

vi.mock('@/lib/dataStore', async () => {
  const local = await import('@/lib/localStore')
  const errors = await import('@/lib/dataStoreErrors')
  return { store: local, USE_POSTGRES: false, DataStoreError: errors.DataStoreError }
})

import { POST as submit } from '@/app/api/public/questionnaires/route'
import * as local from '@/lib/localStore'

let directory: string
let sequence = 0

async function seed(
  customers: Customer[],
  reservations: Reservation[] = [reservationFor()],
  questionnaires: QuestionnaireData[] = [],
) {
  await fs.writeFile(path.join(directory, 'customers.json'), JSON.stringify(customers))
  await fs.writeFile(path.join(directory, 'reservations.json'), JSON.stringify(reservations))
  await fs.writeFile(path.join(directory, 'questionnaires.json'), JSON.stringify(questionnaires))
}

function submission(overrides: Record<string, unknown> = {}, submissionId?: string) {
  sequence += 1
  const id = submissionId ?? `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
  return submit(new NextRequest('http://localhost/api/public/questionnaires', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...taroForm, ...overrides, accessToken: 'input-token-with-at-least-128-bits', submissionId: id }),
  }))
}

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-ledger-'))
  vi.stubEnv('LOCAL_DATA_DIR', directory)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await fs.rm(directory, { recursive: true, force: true })
})

describe('JSON保存方式：公開問診から台帳への反映', () => {
  it('1人予約の問診を提出したときに次の参加者を案内しない', async () => {
    await seed([], [{ ...reservationFor(), guestCount: 1 }])

    const response = await submission()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      qrToken: expect.any(String),
      hasNextParticipant: false,
    })
  })

  it('代表者本人の問診で新規顧客を作り、予約の顧客IDにする。同伴者の問診では上書きしない', async () => {
    await seed([otherCustomer()])
    const response = await submission()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ hasNextParticipant: true })
    const representativeId = (await local.getQuestionnaires())[0].customerId
    expect((await local.getReservations())[0].customerId).toBe(representativeId)

    expect((await submission({
      lastName: '比嘉', firstName: '三郎', lastNameKana: 'ヒガ', firstNameKana: 'サブロウ',
      email: 'saburo@example.com', phone: '070-1111-2222', birthDate: '1980-08-08',
    })).status).toBe(200)
    expect((await local.getReservations())[0].customerId).toBe(representativeId)
    expect(await local.getCustomers()).toHaveLength(3)
  })

  it('同じ送信IDの再送でも顧客は1人で、問診では来店回数を加算しない（受付時に加算。Issue #96）', async () => {
    await seed([])
    await submission({}, '00000000-0000-4000-8000-00000000aaaa')
    await submission({}, '00000000-0000-4000-8000-00000000aaaa')
    const customers = await local.getCustomers()
    expect(customers).toHaveLength(1)
    expect(customers[0]).toMatchObject({ visitCount: 0, lastVisit: '', healthNotes: '心臓疾患' })
  })

  it('完了済みの問診を同じ送信IDで再送しても、スタッフが直した台帳を戻さない', async () => {
    const submissionId = '00000000-0000-4000-8000-00000000cccc'
    await seed([])
    expect((await submission({}, submissionId)).status).toBe(200)
    const [created] = await local.getCustomers()
    await local.updateCustomer(created.id, { healthNotes: 'スタッフ確認：持病は完治', updatedAt: '2026-10-06T01:00:00.000Z' })

    expect((await submission({}, submissionId)).status).toBe(200)

    expect(await local.getCustomers()).toEqual([
      expect.objectContaining({ healthNotes: 'スタッフ確認：持病は完治', updatedAt: '2026-10-06T01:00:00.000Z' }),
    ])
  })

  it('顧客IDのない保存済み問診の再送では顧客を作らず、本人確認待ちにする', async () => {
    const submissionId = '00000000-0000-4000-8000-00000000bbbb'
    await seed([], [reservationFor()], [{
      ...(taroForm as unknown as QuestionnaireData),
      id: 'Q-OLD',
      reservationId: 'R-1',
      submissionId,
      submittedAt: '2026-10-05T00:00:00.000Z',
      qrToken: 'legacy-token',
      qrExpiresAt: '2026-10-06T15:00:00.000Z',
      submissionState: 'pending',
      staffReviewStatus: '未確認',
    }])

    expect((await submission({}, submissionId)).status).toBe(200)
    expect((await submission({}, submissionId)).status).toBe(200)

    expect(await local.getCustomers()).toHaveLength(0)
    const [questionnaire] = await local.getQuestionnaires()
    expect(questionnaire.customerId).toBeFalsy()
    expect(questionnaire.staffReviewStatus).toBe('要対応')
    expect(questionnaire.submissionState).toBe('complete')
  })
})
