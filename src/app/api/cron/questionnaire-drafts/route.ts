import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { cleanupExpiredQuestionnaireDrafts } from '@/lib/questionnaireDraftStore'
import { StoreBusyError } from '@/lib/storeLock'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET
  const expected = Buffer.from(`Bearer ${secret}`)
  const provided = Buffer.from(request.headers.get('authorization') ?? '')
  if (!secret || expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    return NextResponse.json({ deleted: await cleanupExpiredQuestionnaireDrafts() })
  } catch (error) {
    if (error instanceof StoreBusyError) {
      return NextResponse.json({ error: 'Draft store is busy' }, { status: 503 })
    }
    console.error('[POST /api/cron/questionnaire-drafts]', error instanceof Error ? error.name : 'UnknownError')
    return NextResponse.json({ error: 'Draft cleanup failed' }, { status: 500 })
  }
}
