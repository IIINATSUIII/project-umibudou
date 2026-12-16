'use client'

import { useEffect, useState } from 'react'
import { login } from '@/lib/auth'
import { DEFAULT_STAFF_ROLE_ID, type PublicRoleOption } from '@/lib/permissions'
import { resolveLoginMode, staffLoginDestination } from '@/lib/staffLoginDestination'

export default function LoginPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [roles, setRoles] = useState<PublicRoleOption[]>([])
  const [requestedRoleId, setRequestedRoleId] = useState(DEFAULT_STAFF_ROLE_ID)
  const [setupCode, setSetupCode] = useState('')
  const [adminSetupAvailable, setAdminSetupAvailable] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)

  // 登録画面で選択できる希望役職一覧と、最初のオーナー用の初期設定コード欄を出すかを取得する。
  useEffect(() => {
    if (resolveLoginMode(window.location.search) === 'register') {
      setMode('register')
    }
    fetch('/api/auth/register', { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        setAdminSetupAvailable(data?.adminSetupAvailable === true)
        if (Array.isArray(data?.roles) && data.roles.length > 0) {
          const loadedRoles = data.roles as PublicRoleOption[]
          setRoles(loadedRoles)
          if (!loadedRoles.some((r) => r.id === DEFAULT_STAFF_ROLE_ID)) {
            setRequestedRoleId(loadedRoles[0].id)
          }
        }
      })
      .catch(() => undefined)
  }, [])

  const selectedRole = roles.find((r) => r.id === requestedRoleId)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setNotice('')
    setLoading(true)
    try {
      if (mode === 'register') {
        const response = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            email,
            displayName,
            password,
            passwordConfirmation,
            ...(requestedRoleId ? { requestedRoleId } : {}),
            ...(adminSetupAvailable && setupCode.trim() ? { setupCode } : {}),
          }),
        })
        const data = await response.json().catch(() => ({}))
        setLoading(false)
        if (!response.ok) {
          setError(data.error || 'アカウントを作成できませんでした')
          return
        }
        if (data.admin) {
          // Cookie認証を取り直すため、クライアントルーターではなく全ページを再読込する。
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign('/dashboard')
          return
        }
        setMode('login')
        setPassword('')
        setPasswordConfirmation('')
        setDisplayName('')
        setShowPassword(false)
        setNotice('登録を受け付けました。管理者が役職を確認・承認するとログインできるようになります。')
        return
      }

      const result = await login(email, password)
      if (result.ok) {
        // 新しいCookieでproxyを通し、受付先へ直接戻す。
        window.location.assign(staffLoginDestination(new URLSearchParams(window.location.search).get('next')))
        return
      }
      setError(result.error || 'メールアドレスまたはパスワードが正しくありません')
    } catch {
      setError('ログインできませんでした。通信状態を確認して再度お試しください。')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-card rounded-lg border border-border p-8">
        <div className="text-center mb-6">
          <div className="text-5xl mb-3">🤿</div>
          <h1 className="text-xl font-bold text-gray-800">沖ダイブ・パートナー</h1>
          <p className="text-sm text-gray-500 mt-1">スタッフログイン</p>
        </div>

        <div className="grid grid-cols-2 gap-1 bg-gray-100 rounded-lg p-1 mb-5">
          <button type="button" onClick={() => { setMode('login'); setError(''); setNotice('') }} className={`rounded-md py-2 text-sm ${mode === 'login' ? 'bg-ocean-50 font-semibold text-ocean-700' : 'text-gray-500'}`}>
            ログイン
          </button>
          <button type="button" onClick={() => { setMode('register'); setError(''); setNotice('') }} className={`rounded-md py-2 text-sm ${mode === 'register' ? 'bg-ocean-50 font-semibold text-ocean-700' : 'text-gray-500'}`}>
            アカウント作成
          </button>
        </div>

        {notice && <p role="status" className="mb-4 rounded-lg px-3 py-2 text-sm bg-green-50 text-green-800">{notice}</p>}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <p className={`rounded-lg text-sm px-3 py-2 ${adminSetupAvailable ? 'bg-amber-50 text-amber-900' : 'bg-blue-50 text-blue-800'}`}>
              {adminSetupAvailable
                ? 'まだオーナーが登録されていません。最初のオーナーとして登録する場合は、初期設定コードを入力してください。'
                : '登録後、オーナーまたは店長が承認するとログインできるようになります。'}
            </p>
          )}
          {mode === 'register' && (
            <div>
              <label htmlFor="staff-display-name" className="block text-sm font-medium text-gray-700 mb-1">氏名</label>
              <input id="staff-display-name" type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={100} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500" />
            </div>
          )}
          {mode === 'register' && roles.length > 0 && (
            <div>
              <label htmlFor="requested-role" className="block text-sm font-medium text-gray-700 mb-1">
                希望する役職
              </label>
              <select
                id="requested-role"
                value={requestedRoleId}
                onChange={(e) => setRequestedRoleId(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-ocean-500"
              >
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
              {selectedRole && (
                <div className="mt-1.5 flex items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-2 text-xs text-slate-600">
                  <span
                    className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: selectedRole.color }}
                  />
                  <div>
                    <p className="font-medium text-slate-700">{selectedRole.name}</p>
                    {selectedRole.description && <p className="mt-0.5 text-slate-500">{selectedRole.description}</p>}
                  </div>
                </div>
              )}
              <p className="mt-1 text-[11px] text-gray-400">
                ※ 選択した役職は希望として送信されます。承認されるまで権限は付与されません。
              </p>
            </div>
          )}
          <div>
            <label htmlFor="staff-email" className="block text-sm font-medium text-gray-700 mb-1">
              メールアドレス
            </label>
            <input
              id="staff-email"
              autoComplete="username"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff@okidive.com"
              required
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500"
            />
          </div>

          <div>
            <label htmlFor="staff-password" className="block text-sm font-medium text-gray-700 mb-1">
              パスワード
            </label>
            <input
              id="staff-password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500"
            />
          </div>

          {mode === 'register' && (
            <>
              <div>
                <label htmlFor="staff-password-confirmation" className="block text-sm font-medium text-gray-700 mb-1">パスワード（確認）</label>
                <input id="staff-password-confirmation" type={showPassword ? 'text' : 'password'} value={passwordConfirmation} onChange={(e) => setPasswordConfirmation(e.target.value)} required className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500" />
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-500">
                <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} /> パスワードを表示
              </label>
              <p className="text-xs text-gray-400">12文字以上で設定してください。</p>
              {adminSetupAvailable && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <label htmlFor="setup-code" className="block text-sm font-medium text-amber-900 mb-1">初期設定コード（最初のオーナーのみ）</label>
                  <input id="setup-code" type="password" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} autoComplete="off" className="w-full border border-amber-300 bg-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500" />
                  <p className="text-xs text-amber-800 mt-1">サーバーに設定した初期設定コード（ADMIN_SETUP_CODE）を入力すると、オーナーとして登録してすぐにログインできます。空欄なら通常の登録申請になります。</p>
                </div>
              )}
            </>
          )}

          {error && (
            <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-ocean-600 text-white py-2.5 rounded-lg font-medium text-sm hover:bg-ocean-700 transition-colors disabled:opacity-50"
          >
            {loading ? (mode === 'register' ? '作成中…' : 'ログイン中…') : (mode === 'register' ? 'アカウントを作成' : 'ログイン')}
          </button>
        </form>

        <p className="mt-5 text-xs text-center text-gray-400">
          店舗のスタッフ用アカウントでログインしてください。
        </p>
      </div>
    </div>
  )
}
