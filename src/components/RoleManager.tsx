'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  ALL_PERMISSIONS,
  DEFAULT_STAFF_ROLE_ID,
  PERMISSION_CATEGORIES,
  ROLE_COLOR_PRESETS,
  type PermissionKey,
  type StaffRoleRecord,
} from '@/lib/permissions'

type RoleManagerProps = {
  roles: StaffRoleRecord[]
  canManageRoles: boolean
  onChanged: () => Promise<void>
}

export default function RoleManager({ roles, canManageRoles, onChanged }: RoleManagerProps) {
  const [selectedId, setSelectedId] = useState<string | '__new__'>(roles[0]?.id ?? '__new__')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [color, setColor] = useState('#0284c7')
  const [permissions, setPermissions] = useState<PermissionKey[]>([])
  const [fallbackRoleId, setFallbackRoleId] = useState(DEFAULT_STAFF_ROLE_ID)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const selectedRole = useMemo(
    () => (selectedId === '__new__' ? null : roles.find((r) => r.id === selectedId) ?? null),
    [roles, selectedId],
  )

  useEffect(() => {
    if (selectedId !== '__new__' && !roles.some((r) => r.id === selectedId) && roles.length > 0) {
      setSelectedId(roles[0].id)
    }
  }, [roles, selectedId])

  useEffect(() => {
    setError('')
    setMessage('')
    if (selectedRole) {
      setName(selectedRole.name)
      setDescription(selectedRole.description)
      setColor(selectedRole.color)
      setPermissions(selectedRole.isAdmin ? [...ALL_PERMISSIONS] : [...selectedRole.permissions])
      const fallbackCandidate =
        roles.find((r) => r.id === DEFAULT_STAFF_ROLE_ID && r.id !== selectedRole.id) ??
        roles.find((r) => r.id !== selectedRole.id)
      setFallbackRoleId(fallbackCandidate?.id ?? DEFAULT_STAFF_ROLE_ID)
    } else if (selectedId === '__new__') {
      setName('')
      setDescription('')
      setColor('#0284c7')
      setPermissions(['reservations.read', 'customers.read', 'roster.read'])
    }
  }, [selectedRole, selectedId, roles])

  const isCreating = selectedId === '__new__'
  const isOwnerLocked = Boolean(selectedRole?.isAdmin)
  const isReadOnly = !canManageRoles

  function togglePermission(key: PermissionKey) {
    if (isReadOnly || isOwnerLocked) return
    setPermissions((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    )
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (isReadOnly) return
    setError('')
    setMessage('')
    setSaving(true)
    try {
      const response = await fetch('/api/auth/roles', {
        method: isCreating ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          isCreating
            ? { name, description, color, permissions }
            : { id: selectedRole?.id, name, description, color, permissions },
        ),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(data.error || '役職を保存できませんでした')
        return
      }
      await onChanged()
      if (isCreating && data.role?.id) {
        setSelectedId(data.role.id)
        setMessage(`役職「${data.role.name}」を作成しました。`)
      } else {
        setMessage(`役職「${data.role?.name ?? name}」を保存しました。`)
      }
    } catch {
      setError('通信エラーが発生しました。時間をおいて再度お試しください。')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!selectedRole || selectedRole.isSystem || selectedRole.isAdmin || isReadOnly) return
    const memberCount = selectedRole.memberCount ?? 0
    const confirmText =
      memberCount > 0
        ? `役職「${selectedRole.name}」を削除し、所属している ${memberCount} 名を指定した移行先役職へ変更します。よろしいですか？`
        : `役職「${selectedRole.name}」を削除します。よろしいですか？`
    if (!window.confirm(confirmText)) return

    setError('')
    setMessage('')
    setDeleting(true)
    try {
      const response = await fetch('/api/auth/roles', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedRole.id,
          ...(memberCount > 0 ? { fallbackRoleId } : {}),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(data.error || '役職を削除できませんでした')
        return
      }
      await onChanged()
      setSelectedId(roles.find((r) => r.id !== selectedRole.id)?.id ?? '__new__')
      setMessage(`役職「${selectedRole.name}」を削除しました。`)
    } catch {
      setError('通信エラーが発生しました。時間をおいて再度お試しください。')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-4">
      {!canManageRoles && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          役職の作成・編集・削除はオーナー権限を持つアカウントのみが行えます（現在は閲覧モードです）。
        </div>
      )}
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {message && (
        <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">
          {message}
        </p>
      )}

      <div className="grid grid-cols-1 gap-5 md:grid-cols-[260px_1fr]">
        {/* 左ペイン：Discord風ロール一覧 */}
        <aside className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <div className="mb-2 flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              役職一覧（{roles.length}）
            </h2>
            {canManageRoles && (
              <button
                type="button"
                onClick={() => setSelectedId('__new__')}
                className="inline-flex items-center gap-1 rounded-lg bg-ocean-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-ocean-700"
              >
                ＋ 新規作成
              </button>
            )}
          </div>

          <div className="space-y-1">
            {roles.map((role) => {
              const active = selectedId === role.id
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setSelectedId(role.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                    active
                      ? 'bg-ocean-50 font-semibold text-ocean-800'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: role.color }}
                    />
                    <span className="truncate">{role.name}</span>
                    {role.isSystem && (
                      <span className="text-[11px] text-slate-400" title="システム役職">🔒</span>
                    )}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                    {role.memberCount ?? 0}人
                  </span>
                </button>
              )
            })}
          </div>
        </aside>

        {/* 右ペイン：役職設定＆権限トグル */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <form onSubmit={handleSave} className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-sm text-white shadow-sm"
                  style={{ backgroundColor: color }}
                >
                  🛡
                </span>
                <div>
                  <h3 className="text-base font-bold text-slate-800">
                    {isCreating ? '新しい役職を作成' : `役職を編集：${selectedRole?.name ?? ''}`}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isCreating
                      ? '役職名・カラー・権限を設定して作成します。'
                      : '権限を変更すると、この役職を持つスタッフのAPI・画面へ即座に反映されます。'}
                  </p>
                </div>
              </div>
              {selectedRole?.isSystem && (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                  🔒 システム標準
                </span>
              )}
            </div>

            {/* 基本情報 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="role-name" className="mb-1 block text-xs font-semibold text-slate-700">
                  役職名 <span className="text-red-500">*</span>
                </label>
                <input
                  id="role-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={isReadOnly}
                  required
                  maxLength={40}
                  placeholder="例：ガイド、受付担当、アルバイト"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500 disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  ロールカラー
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {ROLE_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      disabled={isReadOnly}
                      title={preset.label}
                      onClick={() => setColor(preset.hex)}
                      className={`h-7 w-7 rounded-full border-2 transition-transform ${
                        color.toLowerCase() === preset.hex.toLowerCase()
                          ? 'scale-110 border-slate-900'
                          : 'border-white shadow-sm hover:scale-105'
                      }`}
                      style={{ backgroundColor: preset.hex }}
                    />
                  ))}
                  <input
                    type="text"
                    aria-label="カスタムカラーコード"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    disabled={isReadOnly}
                    maxLength={7}
                    className="w-24 rounded-lg border border-slate-300 px-2 py-1 font-mono text-xs uppercase disabled:bg-slate-50"
                  />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="role-desc" className="mb-1 block text-xs font-semibold text-slate-700">
                  説明（アカウント作成画面の案内にも表示されます）
                </label>
                <input
                  id="role-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={isReadOnly}
                  maxLength={200}
                  placeholder="この役職の担当業務や権限の範囲を入力"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500 disabled:bg-slate-50"
                />
              </div>
            </div>

            {/* 権限マトリクス */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-800">権限設定</h4>
                <span className="text-xs text-slate-500">
                  {permissions.length} / {ALL_PERMISSIONS.length} 件有効
                </span>
              </div>

              {isOwnerLocked && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                  オーナー役職は管理者ロックアウトを防ぐため、常にすべての権限が有効で固定されています。役職名やカラー、説明のみ変更できます。
                </div>
              )}

              <div className="space-y-4">
                {PERMISSION_CATEGORIES.map((category) => (
                  <div
                    key={category.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                  >
                    <div className="mb-3">
                      <h5 className="text-sm font-semibold text-slate-800">{category.label}</h5>
                      <p className="text-xs text-slate-500">{category.description}</p>
                    </div>
                    <div className="divide-y divide-slate-200/70 rounded-lg border border-slate-200 bg-white">
                      {category.items.map((item) => {
                        const checked = isOwnerLocked || permissions.includes(item.key)
                        const disabled = isReadOnly || isOwnerLocked
                        return (
                          <label
                            key={item.key}
                            className={`flex items-start justify-between gap-4 px-3.5 py-3 ${
                              disabled ? 'cursor-default opacity-80' : 'cursor-pointer hover:bg-slate-50'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-slate-800">{item.label}</p>
                              <p className="text-xs text-slate-500">{item.description}</p>
                            </div>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => togglePermission(item.key)}
                              className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-ocean-600 focus:ring-ocean-500"
                            />
                          </label>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 保存・削除アクション */}
            {canManageRoles && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-lg bg-ocean-600 px-4 py-2 text-sm font-semibold text-white hover:bg-ocean-700 disabled:opacity-50"
                  >
                    {saving ? '保存中…' : isCreating ? '役職を作成' : '変更を保存'}
                  </button>
                  {selectedRole && (
                    <button
                      type="button"
                      onClick={() => {
                        setName(selectedRole.name)
                        setDescription(selectedRole.description)
                        setColor(selectedRole.color)
                        setPermissions(
                          selectedRole.isAdmin ? [...ALL_PERMISSIONS] : [...selectedRole.permissions],
                        )
                        setError('')
                        setMessage('')
                      }}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
                    >
                      元に戻す
                    </button>
                  )}
                </div>

                {selectedRole && !selectedRole.isSystem && !selectedRole.isAdmin && (
                  <div className="flex flex-wrap items-center gap-2">
                    {(selectedRole.memberCount ?? 0) > 0 && (
                      <div className="flex items-center gap-1.5 text-xs text-slate-600">
                        <span>削除時の移行先:</span>
                        <select
                          value={fallbackRoleId}
                          onChange={(e) => setFallbackRoleId(e.target.value)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        >
                          {roles
                            .filter((r) => r.id !== selectedRole.id)
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                        </select>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={handleDelete}
                      disabled={deleting}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      {deleting ? '削除中…' : 'この役職を削除'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </form>
        </section>
      </div>
    </div>
  )
}
