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
  retryingExisting?: boolean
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
  retryingExisting = false,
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
            disabled={adding || reservationUnconfirmed}
            onClick={onAdd}
            className="min-h-11 w-full"
          >
            {adding ? '処理中…' : retryingExisting ? '来店記録を再確認' : '名簿に追加して受付を完了'}
          </Button>
          <p className="text-xs text-slate-500">{visitCountGuideText}</p>
        </>
      )}
    </>
  )
}
