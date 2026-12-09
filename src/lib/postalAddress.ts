/**
 * 郵便番号から住所を入れる（Issue #180）。
 * 検索には zipcloud の郵便番号検索API（日本郵便のデータ）を使う。外部へ送るのは郵便番号7桁だけで、
 * 問診URL（合言葉を含む）が相手に伝わらないように参照元も送らない。
 */
const SEARCH_URL = 'https://zipcloud.ibsnet.co.jp/api/search'
const TIMEOUT_MS = 5000

type SearchResult = { address1?: unknown; address2?: unknown; address3?: unknown }

/** 検索できる形（7桁の数字）にする。全角・ハイフン・〒は取り除く。7桁でなければ空文字 */
export function postalCodeDigits(value: string): string {
  const digits = value.normalize('NFKC').replace(/[\s\-‐‑‒–—ー−〒]/g, '')
  return /^\d{7}$/.test(digits) ? digits : ''
}

/** 検索結果から入れる住所。町域が複数ある郵便番号は、共通する部分（都道府県・市区町村）まで */
export function addressFromResults(results: SearchResult[]): string {
  let address = ''
  for (const key of ['address1', 'address2', 'address3'] as const) {
    const parts = new Set(results.map((result) => (typeof result[key] === 'string' ? result[key] as string : '')))
    if (parts.size !== 1) break
    address += [...parts][0]
  }
  return address
}

/** 住所を検索する。見つからない・通信できない場合は空文字（手入力を妨げない） */
export async function lookupAddress(digits: string, signal?: AbortSignal): Promise<string> {
  // AbortSignal.any は古いスマホのブラウザにないので使わない
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, TIMEOUT_MS)
  signal?.addEventListener('abort', abort)
  try {
    const response = await fetch(`${SEARCH_URL}?zipcode=${digits}`, {
      signal: controller.signal,
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
    })
    if (!response.ok) return ''
    const body = await response.json() as { status?: unknown; results?: unknown }
    return body.status === 200 && Array.isArray(body.results) ? addressFromResults(body.results) : ''
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

/**
 * 郵便番号の入力のたびに input() を呼ぶ。住所の欄が空か、前回自動で入れた内容のままのときだけ入れ、
 * 手で入力した住所は上書きしない。applyAddress は現在の住所と郵便番号を使って更新する。
 */
export function createAddressAutofill(
  applyAddress: (update: (address: string, postalCode: string) => string) => void,
  lookup: (digits: string, signal?: AbortSignal) => Promise<string> = lookupAddress,
) {
  // React の再評価で直前より古い住所が戻る場合も、入力元の郵便番号を照合する。
  const autofilledAddresses = new Map<string, string>()
  let request: AbortController | null = null
  return {
    async input(postalCode: string): Promise<'unavailable' | undefined> {
      // 入力が変わったら、前の検索とフォームに適用待ちの更新を取り消す。
      request?.abort()
      const controller = new AbortController()
      request = controller

      const digits = postalCodeDigits(postalCode)
      function isCurrent(currentPostalCode: string) {
        return !controller.signal.aborted && postalCodeDigits(currentPostalCode) === digits
      }

      if (autofilledAddresses.size > 0) {
        applyAddress((current, currentPostalCode) => {
          if (!isCurrent(currentPostalCode)) return current
          const sourceDigits = autofilledAddresses.get(current)
          return sourceDigits && sourceDigits !== digits ? '' : current
        })
      }
      if (!digits) return

      const found = await lookup(digits, controller.signal)
      if (controller.signal.aborted) return
      if (!found) return 'unavailable'
      applyAddress((current, currentPostalCode) => {
        if (!isCurrent(currentPostalCode)) return current
        if (current.trim() !== '' && !autofilledAddresses.has(current)) return current
        autofilledAddresses.set(found, digits)
        return found
      })
    },
    cancel(): void {
      request?.abort()
      request = null
      autofilledAddresses.clear()
    },
  }
}
