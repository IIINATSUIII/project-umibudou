import { notFound } from 'next/navigation'
import { loadQuestionnaireAccessScope } from '@/lib/publicAccessScope'
import {
  findReplacementQuestionnaireAccess,
  findReservationByQuestionnaireToken,
  isReplacementQuestionnaireUrlValid,
} from '@/lib/questionnaireToken'

export const dynamic = 'force-dynamic'

export default async function QuestionnaireLayout({ children, params }: {
  children: React.ReactNode
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  if (!id || id.length > 200) notFound()
  // トークンに対応する予約と、その予約の問診だけを読む（全予約・全問診を読まない）
  const { reservations, questionnaires } = await loadQuestionnaireAccessScope(id)
  if (findReservationByQuestionnaireToken(reservations, id)) return children

  const replacement = findReplacementQuestionnaireAccess(reservations, questionnaires, id)
  if (!replacement) notFound()
  const { source, reservation } = replacement
  // 使用済みの交代URLは外枠だけを返し、再送やQRの表示資格はAPIが送信IDで判定する。
  if (!source.replacementUsedByQuestionnaireId && !isReplacementQuestionnaireUrlValid(source, reservation)) notFound()
  return children
}
