/**
 * テーブルを空にするテストが、消してよいDBにだけ接続するための確認。
 * 手元（localhost）の、名前が _test で終わるデータベースだけを許可する。
 *
 * @param {string} connectionString
 */
export function assertDisposableDatabase(connectionString) {
  const url = new URL(connectionString)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  // 接続先を上書きできる指定（?host= など）は受け付けない
  const overridden = ['host', 'hostaddr', 'port', 'dbname', 'database'].some((name) => url.searchParams.has(name))
  const database = decodeURIComponent(url.pathname.slice(1))
  if (!local || overridden || !database.endsWith('_test')) {
    // 接続文字列にはパスワードが含まれるので、表示しない
    throw new Error('TEST_DATABASE_URL は、手元の *_test データベースだけを指定してください（中身は消されます）')
  }
}
