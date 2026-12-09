import { afterEach, describe, expect, it, vi } from 'vitest'
import { addressFromResults, createAddressAutofill, lookupAddress, postalCodeDigits } from '../postalAddress'

const omoromachi = { address1: '沖縄県', address2: '那覇市', address3: 'おもろまち' }

afterEach(() => vi.unstubAllGlobals())

describe('postalCodeDigits', () => {
  it('7桁になったときだけ返す（全角・ハイフン・〒を除く）', () => {
    for (const value of ['9000006', '900-0006', '〒900-0006', '９００－０００６', ' 900 0006 ']) {
      expect(postalCodeDigits(value), value).toBe('9000006')
    }
    for (const value of ['', '900', '900000', '90000061', 'abcdefg']) expect(postalCodeDigits(value), value).toBe('')
  })
})

describe('addressFromResults', () => {
  it('1件なら町域まで、町域が複数なら共通する部分まで', () => {
    expect(addressFromResults([omoromachi])).toBe('沖縄県那覇市おもろまち')
    expect(addressFromResults([omoromachi, { ...omoromachi, address3: '安里' }])).toBe('沖縄県那覇市')
    expect(addressFromResults([omoromachi, { address1: '沖縄県', address2: '浦添市', address3: 'おもろまち' }])).toBe('沖縄県')
    expect(addressFromResults([])).toBe('')
  })
})

describe('lookupAddress', () => {
  const respond = (body: unknown, ok = true) => vi.fn().mockResolvedValue({ ok, json: async () => body })

  it('郵便番号だけを送り、参照元（問診URL）と Cookie は送らない', async () => {
    const fetch = respond({ status: 200, results: [omoromachi] })
    vi.stubGlobal('fetch', fetch)

    expect(await lookupAddress('9000006')).toBe('沖縄県那覇市おもろまち')
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe('https://zipcloud.ibsnet.co.jp/api/search?zipcode=9000006')
    expect(options).toMatchObject({ referrerPolicy: 'no-referrer', credentials: 'omit' })
    expect(options.body).toBeUndefined()
  })

  it.each([
    ['該当なし', respond({ status: 200, results: null })],
    ['エラー応答', respond({ status: 400, results: null })],
    ['HTTPエラー', respond({}, false)],
    ['通信できない', vi.fn().mockRejectedValue(new Error('offline'))],
  ])('%s なら空文字', async (_, fetch) => {
    vi.stubGlobal('fetch', fetch)
    expect(await lookupAddress('9000006')).toBe('')
  })
})

describe('createAddressAutofill', () => {
  const addresses: Record<string, string> = { '9000006': '沖縄県那覇市おもろまち', '9012100': '沖縄県浦添市' }
  const lookup = async (digits: string) => addresses[digits] ?? ''

  /** 画面の住所欄。React と同じく、更新の関数を2回呼ぶ */
  function field(initial = '', search: typeof lookup = lookup) {
    const state = { address: initial, postalCode: '' }
    const autofill = createAddressAutofill((update) => {
      update(state.address, state.postalCode)
      state.address = update(state.address, state.postalCode)
    }, search)
    return {
      state,
      input(postalCode: string) {
        state.postalCode = postalCode
        return autofill.input(postalCode)
      },
      cancel: autofill.cancel,
    }
  }

  it('空の住所欄に入れ、郵便番号を直すと入れ替える', async () => {
    const { state, input } = field()
    await input('900-0006')
    expect(state.address).toBe('沖縄県那覇市おもろまち')
    await input('901-2100')
    expect(state.address).toBe('沖縄県浦添市')
  })

  it('手で入力した住所と、番地を書き足した住所は上書きしない', async () => {
    const manual = field('沖縄県名護市1-2-3')
    await manual.input('9000006')
    expect(manual.state.address).toBe('沖縄県名護市1-2-3')

    const added = field()
    await added.input('9000006')
    added.state.address += '1-1-1'
    await added.input('9012100')
    expect(added.state.address).toBe('沖縄県那覇市おもろまち1-1-1')
  })

  it('見つからない番号や入力途中では、何も変えない', async () => {
    const search = vi.fn(lookup)
    const { state, input } = field('', search)
    await input('900-00')
    expect(search).not.toHaveBeenCalled()
    await input('0000000')
    expect(state.address).toBe('')
  })

  it('入力し直した場合は、後から届いた古い結果を使わない', async () => {
    let finishOld!: (address: string) => void
    const { state, input } = field('', (digits) =>
      digits === '9000006' ? new Promise((resolve) => { finishOld = resolve }) : lookup(digits))
    const old = input('9000006')
    await input('9012100')
    finishOld('沖縄県那覇市おもろまち')
    await old
    expect(state.address).toBe('沖縄県浦添市')
  })

  it('結果を適用するときにフォームの郵便番号を照合する', async () => {
    let update!: (address: string, postalCode: string) => string
    const autofill = createAddressAutofill((next) => { update = next }, lookup)
    await autofill.input('9000006')
    expect(update('', '901-2100')).toBe('')
    expect(update('', '９００－０００６')).toBe('沖縄県那覇市おもろまち')
  })

  it('フォームの入れ替え後は、同じ郵便番号でも適用待ちの結果を破棄する', async () => {
    let update!: (address: string, postalCode: string) => string
    const autofill = createAddressAutofill((next) => { update = next }, lookup)
    await autofill.input('9000006')
    autofill.cancel()
    expect(update('', '900-0006')).toBe('')
  })
})
