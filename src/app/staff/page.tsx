'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Navigation from '@/components/Navigation'
import RoleManager from '@/components/RoleManager'
import StaffRegistrationUrlCard from '@/components/StaffRegistrationUrlCard'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import {
  DEFAULT_STAFF_ROLE_ID,
  hasAnyPermission,
  hasPermission,
  type StaffRoleRecord,
} from '@/lib/permissions'

type Staff = {
  id: string
  email: string
  displayName: string
  role: 'admin' | 'staff'
  roleId: string
  roleName: string
  roleColor: string
  requestedRoleId: string | null
  requestedRoleName: string | null
  requestedRoleColor: string | null
  status: 'active' | 'suspended'
  lastLoginAt: string | null
}

/** 停止中で一度もログインしていないアカウントは、登録後の承認待ちとして扱う。 */
function isPendingApproval(member: Staff): boolean {
  return member.status === 'suspended' && member.lastLoginAt === null
}

export default function StaffPage() {
  const user = useAuthUser()
  const refreshAuth = useAuthRefresh()
  const router = useRouter()
  const [activeTab, setActiveTab] = useState<'staff' | 'roles'>('staff')
  const [staff, setStaff] = useState<Staff[]>([])
  const [roles, setRoles] = useState<StaffRoleRecord[]>([])
  const [approvalRoleIds, setApprovalRoleIds] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  // undefined: 読み込み中 / null: 取得失敗 / string: サーバーが返した共有用の登録 URL
  const [registrationUrl, setRegistrationUrl] = useState<string | null | undefined>(undefined)

  const canManageStaff = hasPermission(user, 'staff.manage')
  const canManageRoles = user?.role === 'admin' && hasPermission(user, 'roles.manage')
  const canAccessPage = hasAnyPermission(user, ['staff.manage', 'roles.manage'])
  const isOwner = user?.role === 'admin'

  const assignableRoles = roles.filter((r) => isOwner || !r.isAdmin)

  const loadAll = useCallback(async () => {
    setError('')
    const requests: Promise<void>[] = []

    if (canManageStaff) {
      requests.push(
        fetch('/api/auth/staff', { cache: 'no-store' }).then(async (res) => {
          if (!res.ok) throw new Error('スタッフ一覧を取得できませんでした')
          const data = await res.json()
          setRegistrationUrl(typeof data.registrationUrl === 'string' && data.registrationUrl ? data.registrationUrl : null)
          const loadedStaff = (data.staff ?? []) as Staff[]
          setStaff(loadedStaff)
          setApprovalRoleIds((prev) => {
            const next = { ...prev }
            for (const member of loadedStaff) {
              if (isPendingApproval(member) && !next[member.id]) {
                next[member.id] = member.requestedRoleId || DEFAULT_STAFF_ROLE_ID
              }
            }
            return next
          })
        }),
      )
    }

    requests.push(
      fetch('/api/auth/roles', { cache: 'no-store' }).then(async (res) => {
        if (!res.ok) throw new Error('役職一覧を取得できませんでした')
        const data = await res.json()
        setRoles((data.roles ?? []) as StaffRoleRecord[])
      }),
    )

    try {
      await Promise.all(requests)
    } catch (err) {
      // 通信失敗・JSON 不正でも「読み込み中」のまま残さない。取得済みの URL があれば保持する。
      setRegistrationUrl((prev) => prev ?? null)
      setError(err instanceof Error ? err.message : 'スタッフ管理情報を取得できません')
    }
  }, [canManageStaff])

  useEffect(() => {
    if (user === undefined) return
    if (!user || !canAccessPage) {
      router.replace('/dashboard')
      return
    }
    if (!canManageStaff && activeTab === 'staff') {
      setActiveTab('roles')
    }
    loadAll()
  }, [user, canAccessPage, canManageStaff, activeTab, router, loadAll])

  function resolveApprovalRoleId(member: Staff): string {
    const selected = approvalRoleIds[member.id] || member.requestedRoleId || DEFAULT_STAFF_ROLE_ID
    if (assignableRoles.some((r) => r.id === selected)) return selected
    return assignableRoles.find((r) => r.id === DEFAULT_STAFF_ROLE_ID)?.id ?? assignableRoles[0]?.id ?? DEFAULT_STAFF_ROLE_ID
  }

  async function updateStaff(
    id: string,
    patch: { roleId?: string; status?: 'active' | 'suspended' },
  ) {
    setError('')
    setMessage('')
    const response = await fetch('/api/auth/staff', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...patch }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(data.error || 'スタッフを更新できません')
      return
    }
    if (data.approved) {
      setMessage(
        data.mail?.sent
          ? `「${data.staff?.roleName ?? 'スタッフ'}」として承認し、本人へ通知メールを送信しました。`
          : `「${data.staff?.roleName ?? 'スタッフ'}」として承認しました。メールは送信されていないため、本人へログインできることを伝えてください。`,
      )
    } else {
      setMessage('スタッフ情報を更新しました。')
    }
    await loadAll()
    await refreshAuth()
  }

  async function rejectStaff(member: Staff) {
    if (
      !window.confirm(
        `${member.displayName}（${member.email}）の登録を却下して削除します。元に戻せません。よろしいですか？`,
      )
    ) {
      return
    }
    setError('')
    setMessage('')
    const response = await fetch('/api/auth/staff', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: member.id }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(data.error || '登録を却下できません')
      return
    }
    setMessage(`${member.displayName}（${member.email}）の登録を却下しました。`)
    await loadAll()
  }

  if (user === undefined || !user || !canAccessPage) {
    return (
      <div className="min-h-screen flex items-center justify-center text-gray-400">
        読み込み中…
      </div>
    )
  }

  const pending = staff.filter(isPendingApproval)
  const registered = staff.filter((member) => !isPendingApproval(member))

  return (
    <div className="min-h-screen bg-background">
      <Navigation />
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 pb-24">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-800">スタッフ・役職管理</h1>
            <p className="mt-0.5 text-xs text-slate-500">
              アカウント承認、役職の割り当て、カスタム役職と権限の設定を行えます。
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
            {canManageStaff && (
              <button
                type="button"
                onClick={() => setActiveTab('staff')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  activeTab === 'staff'
                    ? 'bg-ocean-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span>👤 スタッフ管理</span>
                {pending.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold ${
                      activeTab === 'staff'
                        ? 'bg-white/20 text-white'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {pending.length}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('roles')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors ${
                activeTab === 'roles'
                  ? 'bg-ocean-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>🛡 役職・権限設定</span>
            </button>
          </div>
        </div>

        {activeTab === 'staff' && canManageStaff && (
          <div className="space-y-6">
            {error && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
            )}
            {message && (
              <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">
                {message}
              </p>
            )}

            <StaffRegistrationUrlCard url={registrationUrl} />

            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="mb-1 font-semibold text-slate-800">承認待ち（{pending.length}件）</h2>
              <p className="mb-3 text-xs text-slate-500">
                ログイン画面の「アカウント作成」から申請された人です。本人と希望役職を確認し、付与する役職を選んで承認してください。心当たりのない申請は「却下」で削除できます。
              </p>
              {pending.length === 0 ? (
                <p className="text-sm text-slate-400">承認待ちのアカウントはありません。</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {pending.map((member) => {
                    const selectedRoleId = resolveApprovalRoleId(member)
                    return (
                      <div
                        key={member.id}
                        className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:gap-4"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-slate-800">
                              {member.displayName}
                            </p>
                            {member.requestedRoleName && (
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-700">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: member.requestedRoleColor || '#64748b' }}
                                />
                                希望：{member.requestedRoleName}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500">{member.email}</p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-1.5 text-xs text-slate-600">
                            <span>付与役職:</span>
                            <select
                              aria-label={`${member.displayName}の付与役職`}
                              value={selectedRoleId}
                              onChange={(e) =>
                                setApprovalRoleIds((prev) => ({
                                  ...prev,
                                  [member.id]: e.target.value,
                                }))
                              }
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            >
                              {assignableRoles.map((role) => (
                                <option key={role.id} value={role.id}>
                                  {role.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              updateStaff(member.id, { status: 'active', roleId: selectedRoleId })
                            }
                            className="rounded-lg bg-ocean-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-ocean-700"
                          >
                            承認
                          </button>
                          <button
                            type="button"
                            onClick={() => rejectStaff(member)}
                            className="rounded-lg border border-red-300 px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                          >
                            却下
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="mb-3 font-semibold text-slate-800">
                登録済みスタッフ（{registered.length}名）
              </h2>
              <div className="divide-y divide-slate-100">
                {registered.map((member) => {
                  const lockedForCaller = !isOwner && member.role === 'admin'
                  return (
                    <div
                      key={member.id}
                      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: member.roleColor || '#64748b' }}
                          />
                          <p className="text-sm font-medium text-slate-800">{member.displayName}</p>
                        </div>
                        <p className="text-xs text-slate-500">{member.email}</p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`${member.displayName}の役職`}
                          value={member.roleId}
                          disabled={lockedForCaller}
                          onChange={(e) => updateStaff(member.id, { roleId: e.target.value })}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                        >
                          {(lockedForCaller ? roles : assignableRoles).map((role) => (
                            <option key={role.id} value={role.id}>
                              {role.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={lockedForCaller}
                          onClick={() =>
                            updateStaff(member.id, {
                              status: member.status === 'active' ? 'suspended' : 'active',
                            })
                          }
                          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {member.status === 'active' ? '停止' : '再開'}
                        </button>
                        <span
                          className={`w-12 text-right text-xs font-medium ${
                            member.status === 'active' ? 'text-emerald-600' : 'text-slate-400'
                          }`}
                        >
                          {member.status === 'active' ? '有効' : '停止中'}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          </div>
        )}

        {activeTab === 'roles' && (
          <RoleManager
            roles={roles}
            canManageRoles={canManageRoles}
            onChanged={async () => {
              await loadAll()
              await refreshAuth()
            }}
          />
        )}
      </main>
    </div>
  )
}
