import { describe, expect, it } from 'vitest'
import { assertDisposableDatabase } from './disposable-database.mjs'

describe('assertDisposableDatabase（中身を消すテストの接続先）', () => {
  it('手元の *_test データベースは許可する', () => {
    for (const url of [
      'postgresql://postgres:x@127.0.0.1:55432/oki_dive_test',
      'postgresql://postgres:x@localhost/oki_dive_test',
    ]) {
      expect(() => assertDisposableDatabase(url)).not.toThrow()
    }
  })

  it('開発用のDB・外部のDB・接続先を上書きする指定は拒否し、パスワードを表示しない', () => {
    for (const url of [
      'postgresql://postgres:secret-value@127.0.0.1:55432/oki_dive',
      'postgresql://user:secret-value@ep-example.aws.neon.tech/oki_dive_test',
      'postgresql://user:secret-value@127.0.0.1/oki_dive_test?host=ep-example.aws.neon.tech',
      'postgresql://user:secret-value@127.0.0.1/oki_dive_test?dbname=oki_dive',
      'postgresql://user:secret-value@127.0.0.1/oki_dive_test?database=oki_dive',
    ]) {
      expect(() => assertDisposableDatabase(url)).toThrow(/_test/)
      expect(() => assertDisposableDatabase(url)).not.toThrow(/secret-value/)
    }
  })
})
