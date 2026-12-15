'use client'

import Image from 'next/image'
import { useId, useState } from 'react'
import { focusSquare, type FishFocus } from '@/lib/fish/classify'

const clamp = (fraction: number) => Math.max(0, Math.min(1, fraction))
const offsets: Record<string, FishFocus> = {
  ArrowLeft: { x: -0.05, y: 0 },
  ArrowRight: { x: 0.05, y: 0 },
  ArrowUp: { x: 0, y: -0.05 },
  ArrowDown: { x: 0, y: 0.05 },
}

export default function FishFocusPreview({
  src, focus, onFocusChange,
}: {
  src: string
  focus: FishFocus | null
  onFocusChange: (focus: FishFocus) => void
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const helpId = useId()
  const square = focus && size ? focusSquare(size.width, size.height, focus) : null

  return (
    <div className="space-y-2">
      <div className="flex h-80 items-center justify-center overflow-hidden rounded-xl bg-slate-100">
        <div className="relative" style={size ? {
          width: `min(100%, ${320 * size.width / size.height}px)`,
          aspectRatio: size.width / size.height,
        } : { width: '100%', height: '100%' }}>
          <Image src={src} alt="選択した魚の写真" fill unoptimized sizes="(max-width: 448px) 100vw, 448px"
            className="object-contain"
            onLoad={(event) => {
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget
              if (width && height) setSize({ width, height })
            }} />
          {focus && square && size && (
            <button type="button" aria-label="写真内の判定位置" aria-describedby={helpId}
              className="absolute inset-0 overflow-hidden focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
              onClick={(event) => {
                if (!event.detail) return
                const rect = event.currentTarget.getBoundingClientRect()
                onFocusChange({ x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) })
              }}
              onKeyDown={(event) => {
                const offset = offsets[event.key]
                if (!offset) return
                event.preventDefault()
                onFocusChange({ x: clamp(focus.x + offset.x), y: clamp(focus.y + offset.y) })
              }}>
              <span aria-hidden="true" className="pointer-events-none absolute border-2 border-white shadow-[0_0_0_100vmax_rgba(15,23,42,0.48)]" style={{
                left: `${100 * square.x / size.width}%`,
                top: `${100 * square.y / size.height}%`,
                width: `${100 * square.side / size.width}%`,
                height: `${100 * square.side / size.height}%`,
              }} />
            </button>
          )}
        </div>
      </div>
      {focus && <p id={helpId} className="text-xs text-slate-600">魚をタップするか、矢印キーで判定する枠を動かしてください。</p>}
    </div>
  )
}
