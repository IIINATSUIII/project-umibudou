import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CUSTOMER_FIELDS, QUESTIONNAIRE_FIELDS, columnName } from '../postgresStore'

describe('PostgreSQL の列名への変換', () => {
  it('camelCase を snake_case にする。数字の前も区切る', () => {
    expect(columnName('lastName')).toBe('last_name')
    expect(columnName('cCardType')).toBe('c_card_type')
    expect(columnName('flightWithin48h')).toBe('flight_within_48h')
    expect(columnName('id')).toBe('id')
  })

  it('問診・顧客のすべての項目が、移行ファイルで作られる列と対応している（保存時に「列が無い」エラーにならない）', () => {
    const directory = path.resolve(process.cwd(), 'db', 'migrations')
    const sql = readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => readFileSync(path.join(directory, name), 'utf8'))
      .join('\n')
    const missing = [...QUESTIONNAIRE_FIELDS, ...CUSTOMER_FIELDS]
      .map((field) => columnName(field))
      .filter((column) => !new RegExp(String.raw`\b${column}\b`).test(sql))
    expect(missing).toEqual([])
  })
})
