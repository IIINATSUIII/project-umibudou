import { nextUpdatedAt } from '@/lib/updateVersion'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { NextRequest } from 'next/server'
import { store } from '@/lib/dataStore'
import { MSG } from '@/lib/messages'
import {
  pickEditableFields,
  validateCustomerUpdate,
} from '@/lib/customerValidation'
import {
  appendPrivacyRequestLog,
  PrivacyRequestLogLimitError,
  validatePrivacyRequestInput,
} from '@/lib/privacyRequests'
import { withStoreWriteLock, StoreBusyError } from '@/lib/storeLock'
import { DataStoreConflictError } from '@/lib/dataStoreErrors'
import {
  buildNewCustomer,
  findRegistrationCandidates,
  pickNewCustomerFields,
  validateNewCustomer,
} from '@/lib/customerCreation'
import { describeReasons } from '@/lib/customerMatching'
import type { Customer } from '@/types'
import { nextCustomerId } from '@/lib/customerRegistration'
import { canAccessCustomerHealth, dropCustomerHealthInput, redactCustomerHealth } from '@/lib/customerHealthAccess'

export const dynamic = 'force-dynamic'

/** GET /api/customers — 顧客一覧取得（既定では統合済み顧客を除外。includeMerged=1 で全件取得） */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'customers.read')
  if (!auth.ok) return auth.response

  try {
    const query = req.nextUrl.searchParams.get('q') || ''
    const includeMerged = req.nextUrl.searchParams.get('includeMerged') === '1'
    const customers = query ? await store.searchCustomers(query) : await store.getCustomers()
    return staffJson(
      (includeMerged ? customers : customers.filter((customer) => !customer.mergedIntoCustomerId))
        .map((customer) => redactCustomerHealth(customer, auth.session))
    )
  } catch (err) {
    console.error('[GET /api/customers]', err)
    return staffJson(
      { error: 'Failed to fetch customers' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/customers — スタッフによる顧客の手動新規登録（Issue #141）
 *
 * body: { ...NewCustomerInput, confirmDuplicate? }
 *  - 受け付けるのは NEW_CUSTOMER_FIELDS の列のみ。顧客ID・登録日時・来店回数などはサーバーで決める
 *  - サーバーサイドで検証し、エラーは項目ごとに返す（400 VALIDATION_ERROR）
 *  - 同一人物の可能性がある既存顧客がいれば 409 DUPLICATE_CANDIDATES で候補を返す。
 *    スタッフが別人と確認した場合は confirmDuplicate: true で再送すると登録する
 */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'customers.write')
  if (!auth.ok) return auth.response

  try {
    let body: unknown
    try {
      body = await req.json()
    } catch {
      body = undefined
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson(
        { error: 'INVALID_REQUEST', message: '登録内容が指定されていません。' },
        { status: 400 }
      )
    }
    const values = body as Record<string, unknown>
    // 健康情報（healthNotes）は、問診・健康情報の閲覧権限を持つスタッフだけが登録できる
    const picked = pickNewCustomerFields(values)
    const input = canAccessCustomerHealth(auth.session) ? picked : { ...picked, healthNotes: '' }
    const fields = validateNewCustomer(input)
    if (Object.keys(fields).length > 0) {
      return staffJson(
        { error: 'VALIDATION_ERROR', message: '入力内容を確認してください。', fields },
        { status: 400 }
      )
    }

    // スタッフが別人と確認して再送した場合は照合しない
    const findDuplicates = (customers: Customer[]) =>
      values.confirmDuplicate === true ? [] : findRegistrationCandidates(customers, input)
    const customer = buildNewCustomer(input, nextCustomerId([]), new Date().toISOString())

    // 照合と保存の間に他の登録が割り込まないようにする。
    // PostgreSQL はトランザクション内のロックで、JSON・Sheets は共有の書き込みロックで直列化する
    const result = store.addCustomerUnlessDuplicate
      ? await store.addCustomerUnlessDuplicate(customer, findDuplicates)
      : await withStoreWriteLock(async () => {
          const candidates = findDuplicates(await store.getCustomers())
          if (candidates.length > 0) return { status: 'duplicate' as const, candidates }
          await store.addCustomer(customer)
          return { status: 'created' as const }
        })

    if (result.status === 'duplicate') {
      return staffJson(
        {
          error: 'DUPLICATE_CANDIDATES',
          message: '同一人物の可能性がある顧客が登録されています。',
          candidates: result.candidates.slice(0, 10).map(({ customer: c, reasons }) => ({
            id: c.id,
            lastName: c.lastName,
            firstName: c.firstName,
            lastNameKana: c.lastNameKana,
            firstNameKana: c.firstNameKana,
            birthDate: c.birthDate ?? '',
            phone: c.phone,
            email: c.email,
            reasons: describeReasons(reasons),
          })),
        },
        { status: 409 }
      )
    }
    return staffJson(
      { ok: true, message: '顧客を登録しました。', customer: redactCustomerHealth(customer, auth.session) },
      { status: 201 }
    )
  } catch (err) {
    console.error('[POST /api/customers]', err)
    if (err instanceof StoreBusyError)
      return staffJson({ error: err.message }, { status: 503 })
    return staffJson(
      { error: 'Failed to add customer' },
      { status: 500 }
    )
  }
}

/**
 * PATCH /api/customers — 顧客情報編集（詳細設計書 4-4「顧客情報編集」）
 *
 * body: { id, expectedUpdatedAt?, force?, ...更新する列 }
 *  - 更新できるのは EDITABLE_CUSTOMER_FIELDS の列のみ（ID・来店回数などの自動更新項目は無視）
 *  - サーバーサイドでバリデーションし、保存時に最終更新日時を記録する
 *  - expectedUpdatedAt が最新と食い違う場合は 409（MSG-20）。force: true で後勝ち上書き
 */
export async function PATCH(req: NextRequest) {
  const auth = await requirePermission(req, 'customers.write')
  if (!auth.ok) return auth.response

  try {
    const body = (await req.json()) as Record<string, unknown>
    const id = typeof body.id === 'string' ? body.id : ''
    if (!id) {
      return staffJson(
        { error: 'INVALID_REQUEST', message: '顧客IDが指定されていません。' },
        { status: 400 }
      )
    }

    return await withStoreWriteLock(async () => {
      const all = await store.getCustomers()
      const current = all.find((c) => c.id === id)
      if (!current) {
        return staffJson(
          { error: 'NOT_FOUND', message: '対象の顧客が見つかりません。' },
          { status: 404 }
        )
      }
      if (current.mergedIntoCustomerId) {
        return staffJson(
          {
            error: 'CUSTOMER_MERGED',
            message: `この顧客は ${current.mergedIntoCustomerId} に統合済みのため編集できません。`,
          },
          { status: 409 }
        )
      }

      // 排他制御：原則は後勝ちだが、他スタッフの更新を検知したら一度確認を促す（MSG-20）
      const expectedUpdatedAt = body.expectedUpdatedAt
      if (
        body.force !== true &&
        typeof expectedUpdatedAt === 'string' &&
        (current.updatedAt ?? '') !== expectedUpdatedAt
      ) {
        return staffJson(
          { error: 'CONFLICT', message: MSG.CONFLICT, customer: redactCustomerHealth(current, auth.session) },
          { status: 409 }
        )
      }

      // 健康情報を見られないスタッフの画面は healthNotes を空で送るため、受け付けずに既存の値を残す
      const delta = dropCustomerHealthInput(pickEditableFields(body), auth.session)
      const hasPrivacyRequest = body.privacyRequest !== undefined
      if (Object.keys(delta).length === 0 && !hasPrivacyRequest) {
        return staffJson(
          { error: 'INVALID_REQUEST', message: '更新する項目がありません。' },
          { status: 400 }
        )
      }

      if (hasPrivacyRequest) {
        const validated = validatePrivacyRequestInput(body.privacyRequest)
        if (!validated.ok) {
          return staffJson(
            { error: 'VALIDATION_ERROR', message: validated.error },
            { status: 400 },
          )
        }
        try {
          const appended = appendPrivacyRequestLog(
            current.privacyRequestLogs,
            validated.data,
            auth.session.email || 'スタッフ',
          )
          delta.privacyRequestLogs = appended.serialized
        } catch (err) {
          if (err instanceof PrivacyRequestLogLimitError) {
            return staffJson(
              { error: 'PRIVACY_LOG_LIMIT', message: err.message },
              { status: 409 },
            )
          }
          throw err
        }
      }

      const fields = validateCustomerUpdate(delta, current, all)
      if (Object.keys(fields).length > 0) {
        return staffJson(
          {
            error: 'VALIDATION_ERROR',
            message: '入力内容を確認してください。',
            fields,
          },
          { status: 400 }
        )
      }

      const updatedAt = nextUpdatedAt(current.updatedAt)
      try {
        await store.updateCustomer(
          id,
          { ...delta, updatedAt },
          body.force === true ? undefined : typeof expectedUpdatedAt === 'string' ? expectedUpdatedAt : undefined,
        )
      } catch (error) {
        if (!(error instanceof DataStoreConflictError)) throw error
        const latest = (await store.getCustomers()).find((customer) => customer.id === id)
        return staffJson(
          { error: 'CONFLICT', message: MSG.CONFLICT, customer: redactCustomerHealth(latest ?? current, auth.session) },
          { status: 409 }
        )
      }

      return staffJson({
        ok: true,
        message: MSG.SAVED,
        customer: redactCustomerHealth({ ...current, ...delta, updatedAt }, auth.session),
      })
    })
  } catch (err) {
    console.error('[PATCH /api/customers]', err)
    if (err instanceof StoreBusyError)
      return staffJson({ error: err.message }, { status: 503 })
    return staffJson(
      { error: 'Failed to update customer' },
      { status: 500 }
    )
  }
}
