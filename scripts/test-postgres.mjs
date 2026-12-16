/**
 * PostgreSQL の統合テストを実行する（npm run test:postgres）。
 * - TEST_DATABASE_URL がなければ、使い捨ての Postgres 16（compose.dev.yml と同じイメージ）を Docker で起動し、
 *   終わったら削除する。開発用のDB（compose.dev.yml のコンテナとデータ）には触れない。
 * - TEST_DATABASE_URL があれば、そのDB（手元の *_test のみ）を使う。
 * どちらも、先にマイグレーションを適用する。
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertDisposableDatabase } from './lib/disposable-database.mjs'

// Windows でドライブ文字が小文字のパスから実行すると vitest が失敗するため、実際の表記にそろえる
const root = realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))
const docker = (args, options = {}) => spawnSync('docker', args, { encoding: 'utf8', ...options })
const run = (args, env) => spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' }).status ?? 1

let container
let url = process.env.TEST_DATABASE_URL

function startDatabase() {
  const name = `umibudou-test-pg-${randomBytes(4).toString('hex')}`
  const password = randomBytes(16).toString('hex')
  const started = docker(['run', '-d', '--rm', '--name', name, '-e', `POSTGRES_PASSWORD=${password}`,
    '-e', 'POSTGRES_DB=oki_dive_test', '-p', '127.0.0.1::5432', 'postgres:16-alpine'])
  if (started.status !== 0) {
    throw new Error(`テスト用の PostgreSQL を起動できません。Docker が起動しているか確認してください。\n${started.stderr ?? ''}`)
  }
  container = name
  // 初期化中は一時的にソケットだけで応答するため、TCP で確かめる
  const deadline = Date.now() + 60000
  while (docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'oki_dive_test']).status !== 0) {
    if (Date.now() > deadline) throw new Error('テスト用の PostgreSQL が準備できませんでした')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  }
  const port = docker(['port', name, '5432/tcp']).stdout.trim().split('\n')[0].split(':').pop()
  return `postgresql://postgres:${password}@127.0.0.1:${port}/oki_dive_test`
}

// Ctrl+C では子プロセスだけを止め、使い捨てコンテナを削除してから終了する
process.on('SIGINT', () => {})

try {
  url ||= startDatabase()
  assertDisposableDatabase(url)
  const env = { ...process.env, TEST_DATABASE_URL: url, DATABASE_URL: url }
  process.exitCode = run(['scripts/db-migrate.mjs'], env)
    // 統合テストは同じDBを空にしてから使うため、ファイルを並べて実行しない
    || run(['node_modules/vitest/vitest.mjs', 'run', '.integration.test', '--no-file-parallelism'], env)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  if (container) docker(['rm', '-f', '-v', container])
}
