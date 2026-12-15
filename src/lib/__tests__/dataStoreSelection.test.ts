import { describe, expect, it } from 'vitest'
import {
  assertLocalJsonStoreAllowed,
  DataStoreConfigurationError,
  misconfiguredStore,
  selectDataStore,
} from '@/lib/dataStoreSelection'

const sheets = {
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'sa@example.iam.gserviceaccount.com',
  GOOGLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----',
  GOOGLE_SPREADSHEET_ID: 'sheet-id',
}

describe('主保存先の決定', () => {
  it('DATA_STORE を明示すればその保存先を使う', () => {
    expect(selectDataStore({ DATA_STORE: 'json', NODE_ENV: 'production' })).toEqual({ kind: 'json' })
    expect(selectDataStore({ DATA_STORE: 'postgres', DATABASE_URL: 'postgres://x' })).toEqual({ kind: 'postgres' })
    expect(() => selectDataStore({ DATA_STORE: 'postgres' })).toThrow(/DATABASE_URL/)
    expect(() => selectDataStore({ DATA_STORE: 'mysql' })).toThrow(/Unsupported/)
  })

  it('Sheets の設定が揃っていれば Sheets を使う', () => {
    expect(selectDataStore({ ...sheets, NODE_ENV: 'production' })).toEqual({ kind: 'sheets' })
  })

  it('開発では、Sheets の設定が一部だけならJSONに保存しつつ、不足している項目を警告する', () => {
    const selection = selectDataStore({
      NODE_ENV: 'development',
      GOOGLE_SERVICE_ACCOUNT_EMAIL: sheets.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      GOOGLE_SPREADSHEET_ID: sheets.GOOGLE_SPREADSHEET_ID,
    })
    expect(selection.kind).toBe('json')
    expect('warning' in selection && selection.warning).toMatch(/GOOGLE_PRIVATE_KEY/)
  })

  it('開発で Sheets の設定が何もなければ、警告なしでJSONを使う', () => {
    expect(selectDataStore({ NODE_ENV: 'development' })).toEqual({ kind: 'json' })
  })

  it('本番で保存先が決まらなければ、黙ってJSONにせず設定エラーにする', () => {
    const none = selectDataStore({ NODE_ENV: 'production' })
    expect(none.kind).toBe('misconfigured')
    const partial = selectDataStore({ NODE_ENV: 'production', GOOGLE_SPREADSHEET_ID: 'x' })
    expect(partial.kind).toBe('misconfigured')
    expect('reason' in partial && partial.reason).toMatch(/GOOGLE_PRIVATE_KEY/)
    expect(() => assertLocalJsonStoreAllowed({ NODE_ENV: 'production' })).toThrow(DataStoreConfigurationError)
    expect(() => assertLocalJsonStoreAllowed({ NODE_ENV: 'production', DATA_STORE: 'json' })).not.toThrow()
  })

  it('設定エラーの保存先は、どの操作でも設定エラーを返す', async () => {
    const store = misconfiguredStore<{ getReservations(): Promise<unknown[]> }>('保存先が設定されていません')
    await expect(store.getReservations()).rejects.toBeInstanceOf(DataStoreConfigurationError)
  })
})
