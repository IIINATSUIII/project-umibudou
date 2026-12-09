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
  /** 画面の住所欄。React と同じく、更新の関数を2回呼ぶ */
  function field(initial = '') {
    const state = { address: initial }
    const apply = (update: (current: string) => string) => {
      update(state.address)
      state.address = update(state.address)
    }
    return { state, apply }
  }
  const addresses: Record<string, string> = { '9000006': '沖縄県那覇市おもろまち', '9012100': '沖縄県浦添市' }
  const lookup = async (digits: string) => addresses[digits] ?? ''

  it('空の住所欄に入れ、郵便番号を直すと入れ替える', async () => {
    const { state, apply } = field()
    const autofill = createAddressAutofill(apply, lookup)
    await autofill.input('900-0006')
    expect(state.address).toBe('沖縄県那覇市おもろまち')
    await autofill.input('901-2100')
    expect(state.address).toBe('沖縄県浦添市')
  })

  it('手で入力した住所と、番地を書き足した住所は上書きしない', async () => {
    const manual = field('沖縄県名護市1-2-3')
    await createAddressAutofill(manual.apply, lookup).input('9000006')
    expect(manual.state.address).toBe('沖縄県名護市1-2-3')

    const added = field()
    const autofill = createAddressAutofill(added.apply, lookup)
    await autofill.input('9000006')
    added.state.address += '1-1-1'
    await autofill.input('9012100')
    expect(added.state.address).toBe('沖縄県那覇市おもろまち1-1-1')
  })

  it('見つからない番号や入力途中では、何も変えない', async () => {
    const { state, apply } = field()
    const search = vi.fn(lookup)
    const autofill = createAddressAutofill(apply, search)
    await autofill.input('900-00')
    expect(search).not.toHaveBeenCalled()
    await autofill.input('0000000')
    expect(state.address).toBe('')
  })

  it('番号を訂正して検索できないときは前の自動入力住所を残さない', async () => {
    const { state, apply } = field()
    const autofill = createAddressAutofill(apply, lookup)
    await autofill.input('9000006')
    const correction = autofill.input('0000000')
    expect(state.address).toBe('')
    expect(await correction).toBe('unavailable')
    expect(state.address).toBe('')
  })

  it('番号の表記変更と検索失敗で手入力住所は消えない', async () => {
    const { state, apply } = field()
    const autofill = createAddressAutofill(apply, lookup)
    await autofill.input('9000006')
    const formatting = autofill.input('〒９００－０００６')
    expect(state.address).toBe('沖縄県那覇市おもろまち')
    await formatting
    state.address += '1-1-1'
    await autofill.input('0000000')
    expect(state.address).toBe('沖縄県那覇市おもろまち1-1-1')
  })

  it('入力し直した場合は、後から届いた古い結果を使わない', async () => {
    const { state, apply } = field()
    let finishOld!: (address: string) => void
    const autofill = createAddressAutofill(apply, (digits) =>
      digits === '9000006' ? new Promise((resolve) => { finishOld = resolve }) : lookup(digits))
    const old = autofill.input('9000006')
    await autofill.input('9012100')
    finishOld('沖縄県那覇市おもろまち')
    await old
    expect(state.address).toBe('沖縄県浦添市')
  })

  it('編集のキャンセル後は処理中の検索を破棄し、保存済み住所を保持する', async () => {
    const { state, apply } = field()
    let finish!: (address: string) => void
    const autofill = createAddressAutofill(apply, (digits) =>
      digits === '9000006' ? new Promise((resolve) => { finish = resolve }) : lookup(digits))
    const discarded = autofill.input('9000006')
    autofill.cancel()
    finish('沖縄県那覇市おもろまち')
    expect(await discarded).toBeUndefined()
    expect(state.address).toBe('')
    state.address = '沖縄県那覇市おもろまち'
    await autofill.input('9012100')
    expect(state.address).toBe('沖縄県那覇市おもろまち')
  })
})
