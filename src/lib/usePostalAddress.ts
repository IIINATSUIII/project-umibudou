'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createAddressAutofill } from './postalAddress'

/**
 * 郵便番号の onChange で input、フォームの破棄や入れ替えで cancel を呼ぶ（Issue #180）。
 * applyAddress は最初に渡したものを使い続けるので、state の setter だけを参照すること。
 */
export function usePostalAddress(applyAddress: Parameters<typeof createAddressAutofill>[0]) {
  const [autofill] = useState(() => createAddressAutofill(applyAddress))
  const [addressLookupFailed, setAddressLookupFailed] = useState(false)
  const lookupVersion = useRef(0)
  useEffect(() => () => {
    lookupVersion.current += 1
    autofill.cancel()
  }, [autofill])

  const input = useCallback((postalCode: string) => {
    const version = ++lookupVersion.current
    setAddressLookupFailed(false)
    void autofill.input(postalCode).then((result) => {
      if (version === lookupVersion.current && result === 'unavailable') setAddressLookupFailed(true)
    })
  }, [autofill])

  const cancel = useCallback(() => {
    lookupVersion.current += 1
    autofill.cancel()
    setAddressLookupFailed(false)
  }, [autofill])

  return { input, cancel, addressLookupFailed }
}
