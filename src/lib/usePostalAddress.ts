'use client'

import { useEffect, useState } from 'react'
import { createAddressAutofill } from './postalAddress'

/**
 * 郵便番号の onChange で input、フォームの破棄や入れ替えで cancel を呼ぶ（Issue #180）。
 * applyAddress は最初に渡したものを使い続けるので、state の setter だけを参照すること。
 */
export function usePostalAddress(applyAddress: Parameters<typeof createAddressAutofill>[0]) {
  const [autofill] = useState(() => createAddressAutofill(applyAddress))
  useEffect(() => () => autofill.cancel(), [autofill])
  return autofill
}
