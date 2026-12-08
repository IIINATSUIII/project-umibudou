import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 画面全体の読み込み中表示 */
function PageLoading({ className, label = '読み込み中…' }: { className?: string; label?: string }) {
  return (
    <div role="status" className={cn('flex min-h-screen items-center justify-center gap-2 text-sm text-muted-foreground', className)}>
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  )
}

export { PageLoading }
