'use client'

import { useCallback, useEffect, useState } from 'react'
import { createAddressAutofill } from './postalAddress'

/**
 * 郵便番号の入力欄の onChange で呼ぶ関数を返す（Issue #180）。
 * applyAddress は最初に渡したものを使い続けるので、state の setter だけを参照すること。
 */
export function usePostalAddress(applyAddress: (update: (current: string) => string) => void) {
  const [autofill] = useState(() => createAddressAutofill(applyAddress))
  const [addressLookupFailed, setAddressLookupFailed] = useState(false)
  useEffect(() => () => autofill.cancel(), [autofill])
  const fillAddress = useCallback((postalCode: string) => {
    setAddressLookupFailed(false)
    void autofill.input(postalCode).then((result) => {
      if (result === 'unavailable') setAddressLookupFailed(true)
    })
  }, [autofill])
  const resetAddressLookup = useCallback(() => {
    autofill.cancel()
    setAddressLookupFailed(false)
  }, [autofill])
  return { fillAddress, addressLookupFailed, resetAddressLookup }
}
