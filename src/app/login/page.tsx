'use client'

import { useEffect, useState } from 'react'
import { login } from '@/lib/auth'
import { staffLoginDestination } from '@/lib/staffLoginDestination'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AlertCircle, CheckCircle2, Eye, EyeOff, Info, Loader2, Waves } from 'lucide-react'

export default function LoginPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [setupCode, setSetupCode] = useState('')
  const [adminSetupAvailable, setAdminSetupAvailable] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)

  // 管理者が0人のときだけ、最初の管理者を作るための初期設定コード欄を出す。
  useEffect(() => {
    fetch('/api/auth/register', { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => setAdminSetupAvailable(data?.adminSetupAvailable === true))
      .catch(() => setAdminSetupAvailable(false))
  }, [])

  /**
   * ログイン後はページを読み込み直して遷移する。
   * ログアウト直後は、未ログイン時の「/dashboard → /login」リダイレクトがクライアントのルーターに
   * 残っていることがあり、router.push では /login に戻されてしまうため。
   * 読み込み直すと AuthProvider もCookieから状態を取り直す。
   */
  function goToDashboard() {
    // Cookie認証を取り直すため、クライアントルーターではなく全ページを再読込する。
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign('/dashboard')
  }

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
          goToDashboard()
          return
        }
        setMode('login')
        setPassword('')
        setPasswordConfirmation('')
        setDisplayName('')
        setShowPassword(false)
        setNotice('登録を受け付けました。管理者が承認するとログインできるようになります。')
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

  function switchMode(next: string) {
    if (next !== 'login' && next !== 'register') return
    setMode(next)
    setError('')
    setNotice('')
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-ocean-900 via-ocean-700 to-teal-600 p-4">
      {/* 背景の波（装飾） */}
      <svg aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-40 w-full text-white/10" viewBox="0 0 1440 160" preserveAspectRatio="none">
        <path fill="currentColor" d="M0 96c120-32 240-48 360-32s240 64 360 64 240-48 360-64 240 0 360 32v64H0z" />
      </svg>

      <Card className="relative w-full max-w-sm border-0 shadow-2xl">
        <div className="space-y-6 p-6 sm:p-8">
          <div className="flex flex-col items-center gap-3 text-center">
            <span className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-md">
              <Waves className="size-6" aria-hidden />
            </span>
            <div>
              <h1 className="text-xl font-bold tracking-tight">沖ダイブ・パートナー</h1>
              <p className="mt-1 text-sm text-muted-foreground">スタッフログイン</p>
            </div>
          </div>

          <Tabs value={mode} onValueChange={switchMode}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="login">ログイン</TabsTrigger>
              <TabsTrigger value="register">アカウント作成</TabsTrigger>
            </TabsList>
          </Tabs>

          {notice && (
            <Alert variant="success" role="status"><CheckCircle2 aria-hidden /><AlertDescription>{notice}</AlertDescription></Alert>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <Alert variant={adminSetupAvailable ? 'warning' : 'info'}>
                <Info aria-hidden />
                <AlertDescription>
                  {adminSetupAvailable
                    ? 'まだ管理者が登録されていません。最初の管理者として登録し、初期設定コードを入力してください。'
                    : '登録後、管理者が承認するとログインできるようになります。'}
                </AlertDescription>
              </Alert>
            )}
            {mode === 'register' && (
              <div className="space-y-1.5">
                <Label htmlFor="staff-name">氏名</Label>
                <Input id="staff-name" type="text" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={100} />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="staff-email">メールアドレス</Label>
              <Input
                id="staff-email"
                autoComplete="username"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="staff@okidive.com"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="staff-password">パスワード</Label>
              <div className="relative">
                <Input
                  id="staff-password"
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'パスワードを隠す' : 'パスワードを表示'}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showPassword ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                </button>
              </div>
              {mode === 'register' && <p className="text-xs text-muted-foreground">5文字以上で設定してください。</p>}
            </div>

            {mode === 'register' && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="staff-password-confirm">パスワード（確認）</Label>
                  <Input id="staff-password-confirm" autoComplete="new-password" type={showPassword ? 'text' : 'password'} value={passwordConfirmation} onChange={(e) => setPasswordConfirmation(e.target.value)} required />
                </div>
                {adminSetupAvailable && (
                  <div className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <Label htmlFor="setup-code" className="text-amber-900">初期設定コード（最初の管理者のみ）</Label>
                    <Input id="setup-code" type="password" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} autoComplete="off" className="border-amber-300" />
                    <p className="text-xs text-amber-800">サーバーに設定した初期設定コード（ADMIN_SETUP_CODE）を入力すると、管理者として登録してすぐにログインできます。</p>
                  </div>
                )}
              </>
            )}

            {error && (
              <Alert variant="destructive" role="alert"><AlertCircle aria-hidden /><AlertDescription>{error}</AlertDescription></Alert>
            )}

            <Button type="submit" disabled={loading} size="lg" className="w-full">
              {loading && <Loader2 className="animate-spin" aria-hidden />}
              {loading ? (mode === 'register' ? '作成中…' : 'ログイン中…') : (mode === 'register' ? 'アカウントを作成' : 'ログイン')}
            </Button>
          </form>

          <p className="text-center text-xs text-muted-foreground">
            店舗のスタッフ用アカウントでログインしてください。
          </p>
        </div>
      </Card>
    </div>
  )
}
