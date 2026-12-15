import { cn } from '@/lib/utils'

export default function CheckinNavCount({
  href,
  count,
  className,
}: {
  href: string
  count: number | null
  className?: string
}) {
  if (href !== '/questionnaire/scan' || count === null) return null

  return (
    <span className={cn(
      'inline-flex min-w-4 justify-center whitespace-nowrap rounded px-0.5 text-[10px] leading-4 tabular-nums',
      count > 0 ? 'bg-amber-100 text-amber-900' : 'bg-muted text-muted-foreground',
      className
    )}>
      <span className="sr-only">受付待ち {count}人</span>
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
    </span>
  )
}
