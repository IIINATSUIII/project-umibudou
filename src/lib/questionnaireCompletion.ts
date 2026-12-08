import type { QuestionnaireData, Reservation } from '@/types'

/** 参加者交代・一部キャンセルで枠から外された問診を除外し、有効な参加者かを判定する（Issue #122）。 */
export function isActiveParticipantQuestionnaire(
  questionnaire: Pick<QuestionnaireData, 'participantStatus'>,
): boolean {
  return questionnaire.participantStatus !== 'cancelled' && questionnaire.participantStatus !== 'replaced'
}

/** Return questionnaire records that represent committed guest submissions. */
export function completedQuestionnairesForReservation(
  reservation: Reservation,
  questionnaires: QuestionnaireData[],
): QuestionnaireData[] {
  return questionnaires.filter((questionnaire) =>
    questionnaire.reservationId === reservation.id &&
    isActiveParticipantQuestionnaire(questionnaire) && (
      questionnaire.submissionState === 'complete' ||
      (!questionnaire.submissionState && reservation.questionnaireCompleted)
    ),
  )
}

/** 参加者交代で専用提出資格が発行され、まだ消費されていない交代専用枠かを判定する（Issue #160）。 */
export function isReservedReplacementSlot(
  questionnaire: Pick<
    QuestionnaireData,
    'participantStatus' | 'replacementToken' | 'replacementUsedByQuestionnaireId'
  >,
): boolean {
  return (
    questionnaire.participantStatus === 'replaced' &&
    Boolean(questionnaire.replacementToken) &&
    !questionnaire.replacementUsedByQuestionnaireId
  )
}

/** Pending questionnaires and reserved replacement slots both count against shared-URL capacity. */
export function hasQuestionnaireGuestSlot(
  reservation: Reservation,
  questionnaires: QuestionnaireData[],
): boolean {
  const capacity = Number.isFinite(reservation.guestCount)
    ? Math.max(1, Math.floor(reservation.guestCount))
    : 1
  const usedSlots = questionnaires.filter(
    (questionnaire) =>
      questionnaire.reservationId === reservation.id &&
      (isActiveParticipantQuestionnaire(questionnaire) || isReservedReplacementSlot(questionnaire)),
  ).length
  return usedSlots < capacity
}

/** A shared reservation URL is complete only after every guest has submitted. */
export function hasAllGuestQuestionnaires(
  reservation: Reservation,
  questionnaires: QuestionnaireData[],
): boolean {
  const guestCount = Number.isFinite(reservation.guestCount)
    ? Math.max(1, Math.floor(reservation.guestCount))
    : 1
  return completedQuestionnairesForReservation(reservation, questionnaires).length >= guestCount
}
