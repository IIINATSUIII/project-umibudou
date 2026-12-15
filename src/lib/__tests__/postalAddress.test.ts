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

  it('番号を訂正して検索できないときは前の自動入力住所を残さない', async () => {
    const { state, input } = field()
    await input('9000006')
    const correction = input('0000000')
    expect(state.address).toBe('')
    expect(await correction).toBe('unavailable')
    expect(state.address).toBe('')
  })

  it('番号の表記変更と検索失敗で手入力住所は消えない', async () => {
    const { state, input } = field()
    await input('9000006')
    const formatting = input('〒９００－０００６')
    expect(state.address).toBe('沖縄県那覇市おもろまち')
    await formatting
    state.address += '1-1-1'
    await input('0000000')
    expect(state.address).toBe('沖縄県那覇市おもろまち1-1-1')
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

  it('フォームを入れ替えた後は適用待ちの旧自動住所クリアも破棄する', async () => {
    const updates: Array<(address: string, postalCode: string) => string> = []
    const autofill = createAddressAutofill((update) => { updates.push(update) }, lookup)
    await autofill.input('9000006')
    const savedAddress = updates[0]('', '900-0006')

    expect(await autofill.input('0000000')).toBe('unavailable')
    expect(updates).toHaveLength(2)
    autofill.cancel()

    expect(updates[1](savedAddress, '0000000')).toBe(savedAddress)
  })

  it('入力を続けて訂正したときは再評価でも旧自動入力住所を残さない', async () => {
    const updates: Array<(address: string, postalCode: string) => string> = []
    const autofill = createAddressAutofill((update) => { updates.push(update) }, lookup)
    await autofill.input('9000006')
    const previousAddress = updates[0]('', '9000006')

    await autofill.input('0000000')
    // 先にフォーム更新が評価され、その後の入力で古い更新が再評価される。
    expect(updates[1](previousAddress, '0000000')).toBe('')
    await autofill.input('0000001')
    expect(updates).toHaveLength(3)
    const restoredAddress = updates[1](previousAddress, '0000000')
    expect(restoredAddress).toBe(previousAddress)
    expect(updates[2](restoredAddress, '0000001')).toBe('')
  })

  it('後続の検索結果を評価してから再評価しても、その前の自動入力住所を残さない', async () => {
    const updates: Array<(address: string, postalCode: string) => string> = []
    const autofill = createAddressAutofill((update) => { updates.push(update) }, lookup)
    await autofill.input('9000006')
    const previousAddress = updates[0]('', '9000006')

    await autofill.input('9012100')
    const eagerlyCleared = updates[1](previousAddress, '9012100')
    expect(updates[2](eagerlyCleared, '9012100')).toBe('沖縄県浦添市')

    await autofill.input('0000000')
    // 途中の検索が中断されて更新を再評価すると、最初の住所が現在値に戻る。
    const restoredAddress = updates[2](updates[1](previousAddress, '9012100'), '9012100')
    expect(restoredAddress).toBe(previousAddress)
    expect(updates[3](restoredAddress, '0000000')).toBe('')
  })

  it('以前の補完結果と同じ住所を手入力し直しても、郵便番号の訂正で上書きしない', async () => {
    const { state, input, cancel } = field()
    await input('9000006')
    const manualAddress = state.address
    await input('9012100')
    expect(state.address).not.toBe(manualAddress)

    // 住所欄の onChange と同じ順で補完を取り消してから手入力値を保存する。
    cancel()
    state.address = manualAddress
    await input('0000000')
    await input('9012100')
    expect(state.address).toBe(manualAddress)
  })

  it('編集のキャンセル後は処理中の検索を破棄し、保存済み住所を保持する', async () => {
    let finish!: (address: string) => void
    const { state, input, cancel } = field('', (digits) =>
      digits === '9000006' ? new Promise((resolve) => { finish = resolve }) : lookup(digits))
    const discarded = input('9000006')
    cancel()
    finish('沖縄県那覇市おもろまち')
    expect(await discarded).toBeUndefined()
    expect(state.address).toBe('')
    state.address = '沖縄県那覇市おもろまち'
    await input('9012100')
    expect(state.address).toBe('沖縄県那覇市おもろまち')
  })
})
