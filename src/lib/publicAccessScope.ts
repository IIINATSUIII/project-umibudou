/**
 * 公開API（ログイン不要）で使う「1件の予約に絞った」読み込み。
 *
 * 以前は確認コード1つを照合するために、全予約・全問診（全顧客の健康情報を含む）を毎回読み込んでいた。
 * PostgreSQL ではインデックス付きの問い合わせで該当の予約と、その予約の問診だけを読む。
 * JSON / Sheets は従来どおり全件を読んでから絞り込む（返す範囲は同じ）。
 */
import type { QuestionnaireData, Reservation } from '@/types'
import { store } from './dataStore'

export type ReservationScope = {
  reservations: Reservation[]
  questionnaires: QuestionnaireData[]
}

const EMPTY: ReservationScope = { reservations: [], questionnaires: [] }

function scopeOf(reservations: Reservation[], questionnaires: QuestionnaireData[], reservationId: string | undefined): ReservationScope {
  if (!reservationId) return EMPTY
  return {
    reservations: reservations.filter((reservation) => reservation.id === reservationId),
    questionnaires: questionnaires.filter((questionnaire) => questionnaire.reservationId === reservationId),
  }
}

/** 全件から、問診URLのトークン（共有トークン、または交代用トークン）に対応する予約の範囲を取り出す */
export function questionnaireAccessScopeFromLists(
  reservations: Reservation[],
  questionnaires: QuestionnaireData[],
  token: string,
): ReservationScope {
  if (!token || token.length > 200) return EMPTY
  const shared = reservations.find((reservation) => reservation.questionnaireToken === token)
  const replacement = shared
    ? undefined
    : questionnaires.find((questionnaire) => questionnaire.participantStatus === 'replaced' && questionnaire.replacementToken === token)
  return scopeOf(reservations, questionnaires, shared?.id ?? replacement?.reservationId)
}

/** 問診URLのトークンに対応する予約と、その予約の問診だけを読む */
export async function loadQuestionnaireAccessScope(token: string): Promise<ReservationScope> {
  if (!token || token.length > 200) return EMPTY
  if (store.getQuestionnaireAccessScope) return store.getQuestionnaireAccessScope(token)
  const [reservations, questionnaires] = await Promise.all([store.getReservations(), store.getQuestionnaires()])
  return questionnaireAccessScopeFromLists(reservations, questionnaires, token)
}

/** 予約番号で、その予約だけを読む（問診は読まない） */
export async function loadReservationById(reservationId: string): Promise<Reservation | undefined> {
  if (!reservationId) return undefined
  if (store.getReservationById) return store.getReservationById(reservationId)
  return (await store.getReservations()).find((reservation) => reservation.id === reservationId)
}

/** 予約の問診だけを読む */
export async function loadQuestionnairesForReservation(reservationId: string): Promise<QuestionnaireData[]> {
  if (!reservationId) return []
  if (store.getQuestionnairesByReservationId) return store.getQuestionnairesByReservationId(reservationId)
  return (await store.getQuestionnaires()).filter((questionnaire) => questionnaire.reservationId === reservationId)
}

/**
 * 公開の問診提出（PostgreSQL）用：トークンに対応する予約の範囲に、同じ送信IDの問診を加える。
 * 送信IDが別の予約で使われていないかの確認（409）に、その問診が必要なため。
 */
export async function loadSubmissionScope(token: string, submissionId: string): Promise<ReservationScope> {
  const scope = await loadQuestionnaireAccessScope(token)
  if (!submissionId) return scope
  const prior = store.getQuestionnaireBySubmissionId
    ? await store.getQuestionnaireBySubmissionId(submissionId)
    : (await store.getQuestionnaires()).find((questionnaire) => questionnaire.submissionId === submissionId)
  if (!prior || scope.questionnaires.some((questionnaire) => questionnaire.id === prior.id)) return scope
  return { reservations: scope.reservations, questionnaires: [...scope.questionnaires, prior] }
}
