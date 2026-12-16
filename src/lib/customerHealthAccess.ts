/**
 * 顧客台帳の健康情報（healthNotes）を扱える権限の境界。
 *
 * healthNotes には問診から反映した病歴・服薬・アレルギーの要約（要配慮個人情報）が入る。
 * permissions.ts では病歴・服薬の閲覧を `questionnaires.read`（問診・健康情報の閲覧）に割り当てているため、
 * 顧客台帳の権限（customers.read / customers.write）だけを持つスタッフには、
 * - 応答では healthNotes を空にして返す
 * - 更新では healthNotes を受け付けない（空欄で上書きして消さないため）
 */
import type { Customer } from '@/types'
import { hasPermission } from './permissions'

type Subject = Parameters<typeof hasPermission>[0]

/** 顧客台帳の健康情報（healthNotes）を見たり書いたりできるか */
export function canAccessCustomerHealth(subject: Subject): boolean {
  return hasPermission(subject, 'questionnaires.read')
}

/** 権限がなければ healthNotes を空にした顧客を返す（元のオブジェクトは変更しない） */
export function redactCustomerHealth<T extends Partial<Pick<Customer, 'healthNotes'>>>(
  customer: T,
  subject: Subject,
): T {
  if (canAccessCustomerHealth(subject) || !('healthNotes' in customer)) return customer
  return { ...customer, healthNotes: '' }
}

/** 権限がなければ、保存する差分から healthNotes を取り除く */
export function dropCustomerHealthInput<T extends Partial<Pick<Customer, 'healthNotes'>>>(
  delta: T,
  subject: Subject,
): T {
  if (canAccessCustomerHealth(subject) || !('healthNotes' in delta)) return delta
  const rest = { ...delta }
  delete rest.healthNotes
  return rest
}
