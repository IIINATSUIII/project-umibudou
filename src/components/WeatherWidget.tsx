'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, Thermometer, Waves } from 'lucide-react'
import { fetchWeather, WEATHER_ERROR_MESSAGE } from '@/lib/weather'
import type { WeatherDay } from '@/types'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export default function WeatherWidget() {
  const [days, setDays] = useState<WeatherDay[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetchWeather().then((d) => {
      setDays(d)
      setLoading(false)
    })
  }, [])

  if (loading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <Skeleton className="h-4 w-36" />
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-3 gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-28 rounded-xl" />
            ))}
          </div>
        </CardContent>
      </Card>
    )
  }

  const isError = days.every((d) => d.weather === WEATHER_ERROR_MESSAGE)

  if (isError) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm text-slate-700">
            <Waves className="h-4 w-4 text-ocean-600" />
            沖縄海況（気象庁）
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{WEATHER_ERROR_MESSAGE}</span>
          </div>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="rounded-xl shadow-none">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 whitespace-nowrap text-sm font-semibold text-slate-800">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ocean-50 text-ocean-600">
            <Waves className="h-4 w-4" />
          </span>
          <span>沖縄海況（気象庁）</span>
        </CardTitle>
        <Badge variant="ocean" className="shrink-0 whitespace-nowrap">
          3日間予報
        </Badge>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
          {days.map((d, i) => (
            <div
              key={d.date}
              className={cn(
                'rounded-xl border p-3 text-center transition-colors',
                i === 0
                  ? 'border-ocean-200 bg-gradient-to-b from-ocean-50/90 to-white'
                  : 'border-slate-100 bg-slate-50/70'
              )}
            >
              <div className="mb-1 flex items-center justify-center">
                <span
                  className={cn(
                    'whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
                    i === 0 ? 'bg-ocean-600 text-white' : 'bg-slate-200/70 text-slate-600'
                  )}
                >
                  {i === 0 ? '今日' : i === 1 ? '明日' : '明後日'}
                </span>
              </div>
              <div className="my-1.5 text-2xl leading-none" aria-hidden="true">
                {d.icon}
              </div>
              <div className="mb-2 text-xs font-medium leading-snug text-slate-700">
                {d.weather.length > 14 ? d.weather.slice(0, 14) + '…' : d.weather}
              </div>
              <div className="space-y-1 border-t border-slate-200/60 pt-2 text-[11px] text-slate-500">
                <div className="flex items-center justify-center gap-1 font-medium text-ocean-700">
                  <Waves className="h-3 w-3 shrink-0" />
                  <span>波 {d.wave}</span>
                </div>
                <div className="flex items-center justify-center gap-1 whitespace-nowrap">
                  <Thermometer className="h-3 w-3 shrink-0 text-slate-400" />
                  <span>
                    {d.tempHigh}° / {d.tempLow}°
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
