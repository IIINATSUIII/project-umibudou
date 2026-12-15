/**
 * 主保存先の決定（純粋な関数。テストで環境変数を差し替えて確かめる）。
 *
 * 以前は、保存先が決まらないとき（DATA_STORE 未指定で Sheets の設定が揃っていない）に、
 * 本番でも警告なしでローカルJSON（data/*.json）へ保存していた。サーバーレス環境ではファイルが
 * インスタンスごとに別で再起動で消えるため「保存したのに消える」状態になり、開発でも Sheets の設定を
 * 一部だけ入れていると、スプレッドシートに保存しているつもりでJSONに保存されていた。
 */

export const SHEETS_ENV_KEYS = [
  'GOOGLE_SERVICE_ACCOUNT_EMAIL',
  'GOOGLE_PRIVATE_KEY',
  'GOOGLE_SPREADSHEET_ID',
] as const

export type DataStoreKind = 'postgres' | 'sheets' | 'json'

export type DataStoreSelection =
  | { kind: DataStoreKind; warning?: string }
  | { kind: 'misconfigured'; reason: string }

type Env = Record<string, string | undefined>

function isSet(value: string | undefined): boolean {
  return Boolean(value?.trim())
}

/** Sheets の3つの設定がすべて入っているか（空白だけの値は未設定として扱う）。保存先を選ぶすべての箇所でこれを使う */
export function isSheetsFullyConfigured(env: Env = process.env): boolean {
  return missingSheetsKeys(env).length === 0
}

/** Sheets の設定のうち、未設定のもの */
export function missingSheetsKeys(env: Env): string[] {
  return SHEETS_ENV_KEYS.filter((key) => !isSet(env[key]))
}

export function selectDataStore(env: Env): DataStoreSelection {
  const configured = env.DATA_STORE?.trim()
  if (configured && !['postgres', 'sheets', 'json'].includes(configured)) {
    throw new Error(`Unsupported DATA_STORE value: ${configured}`)
  }
  if (configured === 'postgres' && !isSet(env.DATABASE_URL)) {
    throw new Error('DATA_STORE=postgres requires DATABASE_URL; refusing to fall back to a different store')
  }
  if (configured) return { kind: configured as DataStoreKind }

  const missing = missingSheetsKeys(env)
  if (missing.length === 0) return { kind: 'sheets' }

  const production = env.NODE_ENV === 'production'
  const partial = missing.length < SHEETS_ENV_KEYS.length
  if (production) {
    return {
      kind: 'misconfigured',
      reason: partial
        ? `Google Sheets の設定が不足しています（未設定: ${missing.join(', ')}）。DATA_STORE で保存先を明示してください。`
        : '保存先が設定されていません。本番では DATA_STORE=postgres（または Sheets の設定）を指定してください。',
    }
  }
  return {
    kind: 'json',
    ...(partial
      ? {
          warning: `Google Sheets の設定が一部だけです（未設定: ${missing.join(', ')}）。` +
            'スプレッドシートではなくローカルJSON（data/*.json）に保存します。',
        }
      : {}),
  }
}

/** 本番で保存先が決まらないときに、保存・読み取りの呼び出しで投げるエラー */
export class DataStoreConfigurationError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'DataStoreConfigurationError'
  }
}

/** どのメソッドを呼んでも設定エラーを投げる保存先（本番の設定不足時に、黙ってJSONへ保存しないため） */
export function misconfiguredStore<T extends object>(reason: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (property === 'then') return undefined
      return () => Promise.reject(new DataStoreConfigurationError(reason))
    },
  })
}

/** ローカルJSONへ読み書きする直前に呼ぶ。本番で保存先が決まっていなければ設定エラーにする */
export function assertLocalJsonStoreAllowed(env: Env = process.env): void {
  const selection = selectDataStore(env)
  if (selection.kind === 'misconfigured') throw new DataStoreConfigurationError(selection.reason)
}
