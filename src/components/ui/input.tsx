import * as React from 'react'
import { cn } from '@/lib/utils'

// shadcn/ui Input (MIT)
const fieldClass =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return <input type={type} className={cn(fieldClass, className)} {...props} />
}

/** OS 標準のセレクト（スマホで操作しやすい）に Input と同じ見た目を付けたもの */
function NativeSelect({ className, ...props }: React.ComponentProps<'select'>) {
  return <select className={cn(fieldClass, 'w-auto', className)} {...props} />
}

export { Input, NativeSelect }
