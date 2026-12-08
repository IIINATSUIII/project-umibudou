'use client'

import { ExternalLink, Map } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

const OKINAWA_LAT = 26.2124
const OKINAWA_LON = 127.6809

const WINDY_EMBED_URL = [
  'https://embed.windy.com/embed2.html',
  `?lat=${OKINAWA_LAT}`,
  `&lon=${OKINAWA_LON}`,
  `&detailLat=${OKINAWA_LAT}`,
  `&detailLon=${OKINAWA_LON}`,
  '&zoom=8',
  '&level=surface',
  '&overlay=wind',
  '&product=ecmwf',
  '&menu=true',
  '&message=true',
  '&marker=true',
  '&calendar=now',
  '&pressure=true',
  '&type=map',
  '&location=coordinates',
  '&detail=true',
  '&metricWind=kt',
  '&metricTemp=%C2%B0C',
  '&radarRange=-1',
].join('')

const WINDY_LINK = `https://www.windy.com/${OKINAWA_LAT}/${OKINAWA_LON}/8`

export default function WindyWidget() {
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3.5 sm:px-5">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ocean-50 text-ocean-600">
            <Map className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-800">Windy 海況マップ</h2>
              <Badge variant="ocean" className="text-[10px] uppercase tracking-wider">
                Live map
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              沖縄本島周辺の風・波・雨を地図で確認
            </p>
          </div>
        </div>
        <Button asChild variant="outline" size="xs">
          <a href={WINDY_LINK} target="_blank" rel="noreferrer">
            <span>全画面で開く</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </Button>
      </div>

      <div className="bg-slate-100/80 p-2 sm:p-3">
        <div className="relative aspect-[16/10] min-h-[260px] overflow-hidden rounded-xl bg-slate-200 ring-1 ring-slate-200/80 sm:min-h-0">
          <iframe
            title="Windy 沖縄本島の風況・海況マップ"
            src={WINDY_EMBED_URL}
            className="absolute inset-0 h-full w-full border-0"
            loading="lazy"
            allowFullScreen
          />
        </div>
      </div>

      <p className="px-4 py-2.5 text-xs text-slate-500 sm:px-5">
        地図左上のメニューから「風」「波」「雨」などの表示を切り替えられます。
      </p>
    </Card>
  )
}
