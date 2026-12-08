/**
 * 当日の問診検索で見つからないとき・取得失敗時の復旧導線（Issue #162）。
 * - 検索結果なしだけで「未提出」と判定しない。
 * - 取得失敗・通信断は検索結果なしと区別し、「未提出」とは表示せず再試行・受付保留を案内する。
 * - 予約閲覧権限（reservations.read）がない役職には予約管理リンクを見せず、権限のある担当へつなぐ。
 */

export type ScanFallbackKind = 'none' | 'not_found' | 'load_failed'

export interface ScanFallbackGuidance {
  kind: Exclude<ScanFallbackKind, 'none'>
  title: string
  description: string
  steps: string[]
  showResearch: boolean
  showRetry: boolean
  reservationLink: string | null
  noPermissionNote: string | null
  holdNote: string
}

export function isValidYmdDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function buildScanFallbackGuidance(params: {
  kind: ScanFallbackKind
  canReadReservations: boolean
  today: string
}): ScanFallbackGuidance | null {
  const { kind, canReadReservations, today } = params
  if (kind === 'none') return null

  if (kind === 'load_failed') {
    return {
      kind: 'load_failed',
      title: '問診データを読み込めませんでした（通信不調・取得失敗）',
      description:
        '通信状態やサーバー応答の問題で当日データを確認できていません。時間をおいて再試行するか、確認できるまで受付を保留してください。',
      steps: [
        '通信状態を確認し、「再試行（更新）」で当日データを再取得してください。',
        '通信復旧まで確認できない場合は、受付を保留にしてください。',
      ],
      showResearch: false,
      showRetry: true,
      reservationLink: null,
      noPermissionNote: null,
      holdNote: '取得失敗のため確認できません。復旧まで受付を保留にしてください。',
    }
  }

  const validDate = isValidYmdDate(today) ? today : ''
  const reservationLink = canReadReservations
    ? validDate
      ? `/reservations?date=${encodeURIComponent(validDate)}`
      : '/reservations'
    : null

  return {
    kind: 'not_found',
    title: '該当する当日の問診票が見つかりませんでした',
    description:
      '検索結果が0件でも、表記違いや提出直後の未反映の可能性があるため、この時点では未提出と判定しません。',
    steps: [
      '氏名（漢字・カナ・スペース有無）や電話番号を変えて検索し直してください。',
      '提出直後の可能性があるため、「当日問診を再取得」で最新一覧を読み込んでください。',
      canReadReservations
        ? '予約管理で当日の対象予約を確認し、本当に未提出と確認できた場合のみ問診URL案内またはスタッフ代理入力へ進んでください。'
        : '予約管理の閲覧権限がないため、予約確認権限のある担当スタッフに対象予約と提出状況を確認してもらってください。',
    ],
    showResearch: true,
    showRetry: true,
    reservationLink,
    noPermissionNote: canReadReservations
      ? null
      : '予約管理の閲覧権限がないため予約リンクは表示していません。予約確認権限のある担当へつないでください。',
    holdNote: '予約や提出状況を特定できない場合は、問診の追加や受付完了を行わず受付を保留してください。',
  }
}
