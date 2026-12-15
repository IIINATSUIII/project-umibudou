import Link from 'next/link'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { isConfirmedReservationStatus, isPendingReservationStatus } from '@/lib/reservationStatus'
import type { Reservation } from '@/types'

export type ScanRosterActionProps = {
  reservation: Pick<Reservation, 'status'> | null | undefined
  canReadReservations: boolean
  canWriteRoster: boolean
  adding: boolean
  added: boolean
  onAdd: () => void
  visitCountGuideText: string
}

export function getUnconfirmedReservationWarning(
  reservation: Pick<Reservation, 'status'> | null | undefined,
): string | null {
  if (!reservation || isConfirmedReservationStatus(reservation.status)) return null
  return isPendingReservationStatus(reservation.status)
    ? '予約が確定していないため受付できません。予約管理で確定してください。'
    : 'この予約は確定済みではないため受付できません。予約状況を確認してください。'
}

export default function ScanRosterAction({
  reservation,
  canReadReservations,
  canWriteRoster,
  adding,
  added,
  onAdd,
  visitCountGuideText,
}: ScanRosterActionProps) {
  const warningMessage = getUnconfirmedReservationWarning(reservation)
  const reservationUnconfirmed = warningMessage !== null

  return (
    <>
      {warningMessage && (
        <Alert variant="warning" role="alert">
          <AlertDescription className="space-y-1">
            <p>{warningMessage}</p>
            {canReadReservations && (
              <Link
                href="/reservations"
                className="inline-block font-medium underline underline-offset-2"
              >
                予約管理を開く
              </Link>
            )}
          </AlertDescription>
        </Alert>
      )}
      {canWriteRoster && (
        <>
          <Button
            type="button"
            variant="success"
            disabled={adding || added || reservationUnconfirmed}
            onClick={onAdd}
            className="w-full"
          >
            {adding ? '追加中…' : added ? '名簿に追加しました' : '名簿へ追加'}
          </Button>
          <p className="text-xs text-slate-500">{visitCountGuideText}</p>
        </>
      )}
    </>
  )
}
