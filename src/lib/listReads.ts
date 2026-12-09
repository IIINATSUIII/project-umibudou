/**
 * スタッフ画面の一覧ポーリング用の読取（Issue #68）。
 * Sheetsが主ストアのときだけ短期キャッシュを通し、複数画面の同時ポーリングでも読取枠を守る。
 * 書込・競合チェックの経路では使わず、store から直接最新値を読むこと。
 */

import { store, USES_SHEETS_STORE } from './dataStore'
import { cachedRead } from './readCache'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'

/** fresh: 競合後の再読込・QR照合の事前ロードなど、キャッシュを使わず最新を読む */
export type ListReadOptions = { fresh?: boolean; allowStaleOnRateLimit?: boolean }

export function getReservationsForList({ fresh = false, allowStaleOnRateLimit }: ListReadOptions = {}): Promise<Reservation[]> {
  return USES_SHEETS_STORE
    ? cachedRead('RESERVATIONS', () => store.getReservations(), { force: fresh, allowStaleOnRateLimit })
    : store.getReservations()
}

export function getQuestionnairesForList({ fresh = false, allowStaleOnRateLimit }: ListReadOptions = {}): Promise<QuestionnaireData[]> {
  return USES_SHEETS_STORE
    ? cachedRead('QUESTIONNAIRES', () => store.getQuestionnaires(), { force: fresh, allowStaleOnRateLimit })
    : store.getQuestionnaires()
}

/** 名簿（予約一覧の受付人数・受付画面の来店履歴で使う。Issue #96） */
export function getRosterForList({ fresh = false, allowStaleOnRateLimit }: ListReadOptions = {}): Promise<RosterEntry[]> {
  return USES_SHEETS_STORE
    ? cachedRead('ROSTER', () => store.getRoster(), { force: fresh, allowStaleOnRateLimit })
    : store.getRoster()
}

/** 顧客台帳（受付画面の来店履歴で使う。Issue #96） */
export function getCustomersForList({ fresh = false }: ListReadOptions = {}): Promise<Customer[]> {
  return USES_SHEETS_STORE
    ? cachedRead('CUSTOMERS', () => store.getCustomers(), { force: fresh })
    : store.getCustomers()
}
