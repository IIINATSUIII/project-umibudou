import { Badge } from '@/components/ui/badge'
import { reservationStatusStyle } from '@/lib/reservationStatus'
import { cn } from '@/lib/utils'

/** 予約ステータスのバッジ。色は reservationStatusStyle に従う */
export function StatusBadge({ status, children }: { status: string; children: React.ReactNode }) {
  return (
    <Badge variant="outline" className={cn('border-transparent', reservationStatusStyle(status))}>
      {children}
    </Badge>
  )
}
