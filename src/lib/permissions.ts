/**
 * Issue #103: 役職（ロール）と権限（パーミッション）の正準定義。
 * クライアント・サーバー双方で共有できる純粋モジュール（Node専用APIに依存しない）。
 */

export const ALL_PERMISSIONS = [
  'reservations.read',
  'reservations.write',
  'customers.read',
  'customers.write',
  'questionnaires.read',
  'questionnaires.write',
  'roster.read',
  'roster.write',
  'staff.manage',
  'roles.manage',
] as const

export type PermissionKey = (typeof ALL_PERMISSIONS)[number]

export const OWNER_ROLE_ID = 'role_owner'
export const DEFAULT_STAFF_ROLE_ID = 'role_staff'

export const DEFAULT_STAFF_PERMISSIONS: readonly PermissionKey[] = [
  'reservations.read',
  'reservations.write',
  'customers.read',
  'customers.write',
  'questionnaires.read',
  'questionnaires.write',
  'roster.read',
  'roster.write',
]

export type PermissionCategory = {
  id: string
  label: string
  description: string
  items: {
    key: PermissionKey
    label: string
    description: string
  }[]
}

export const PERMISSION_CATEGORIES: readonly PermissionCategory[] = [
  {
    id: 'reservations',
    label: '予約管理',
    description: '予約一覧の閲覧、新規登録、確定・キャンセル、OTA取込など',
    items: [
      {
        key: 'reservations.read',
        label: '予約の閲覧',
        description: '予約一覧・詳細・ダッシュボードの予約状況を表示できます',
      },
      {
        key: 'reservations.write',
        label: '予約の作成・確定・キャンセル',
        description: '予約の新規登録、ステータス変更、キャンセル処理、問診URL発行、OTA CSV取込を行えます',
      },
    ],
  },
  {
    id: 'customers',
    label: '顧客台帳',
    description: 'お客様の基本情報・来店履歴・ガイドメモの管理',
    items: [
      {
        key: 'customers.read',
        label: '顧客台帳の閲覧',
        description: '顧客一覧・顧客カルテ・ダイブ履歴を検索・閲覧できます',
      },
      {
        key: 'customers.write',
        label: '顧客情報の登録・編集',
        description: '新規顧客の登録や、連絡先・ガイドメモなどの編集を行えます',
      },
    ],
  },
  {
    id: 'questionnaires',
    label: '問診・健康情報',
    description: '要配慮個人情報を含む電子問診票の確認と受付処理',
    items: [
      {
        key: 'questionnaires.read',
        label: '問診・健康情報の閲覧',
        description: 'お客様の病歴・服薬・当日体調などの問診内容を閲覧できます',
      },
      {
        key: 'questionnaires.write',
        label: '問診の登録・健康確認・QR受付',
        description: '健康確認ステータスの更新、スタッフ代理入力、QRコード読取連携を行えます',
      },
    ],
  },
  {
    id: 'roster',
    label: '乗船名簿',
    description: '当日の乗船名簿の確認・出力・受付登録',
    items: [
      {
        key: 'roster.read',
        label: '名簿の閲覧・出力',
        description: '乗船名簿の一覧表示、CSVダウンロード、印刷を行えます',
      },
      {
        key: 'roster.write',
        label: '名簿への受付登録',
        description: 'QR読取または手動照合で当日名簿へお客様を追加できます',
      },
    ],
  },
  {
    id: 'administration',
    label: 'スタッフ・役職管理',
    description: '店舗アカウントの承認・停止と、カスタム役職・権限の設定',
    items: [
      {
        key: 'staff.manage',
        label: 'スタッフ管理',
        description: 'アカウント申請の承認・却下、スタッフの役職変更、利用停止・再開を行えます',
      },
      {
        key: 'roles.manage',
        label: '役職・権限の管理',
        description: '役職の作成・編集・削除および権限の付与・剥奪を行えます',
      },
    ],
  },
]

export const ROLE_COLOR_PRESETS = [
  { hex: '#d97706', label: 'アンバー' },
  { hex: '#0284c7', label: 'オーシャン' },
  { hex: '#059669', label: 'エメラルド' },
  { hex: '#7c3aed', label: 'バイオレット' },
  { hex: '#db2777', label: 'ローズ' },
  { hex: '#dc2626', label: 'レッド' },
  { hex: '#0d9488', label: 'ティール' },
  { hex: '#64748b', label: 'スレート' },
] as const

export type StaffRoleRecord = {
  id: string
  name: string
  description: string
  color: string
  permissions: PermissionKey[]
  isSystem: boolean
  isAdmin: boolean
  sortOrder: number
  memberCount?: number
}

export type PublicRoleOption = Pick<StaffRoleRecord, 'id' | 'name' | 'description' | 'color'>

export const BUILTIN_ROLE_PRESETS: readonly StaffRoleRecord[] = [
  {
    id: OWNER_ROLE_ID,
    name: 'オーナー',
    description: '店舗の全機能・スタッフ管理・役職設定を行える最高権限ロール（削除不可）',
    color: '#d97706',
    permissions: [...ALL_PERMISSIONS],
    isSystem: true,
    isAdmin: true,
    sortOrder: 10,
  },
  {
    id: 'role_manager',
    name: '店長',
    description: '日々の予約・顧客・問診・名簿の運用と、スタッフの承認・管理を担当',
    color: '#0284c7',
    permissions: [...DEFAULT_STAFF_PERMISSIONS, 'staff.manage'],
    isSystem: false,
    isAdmin: false,
    sortOrder: 20,
  },
  {
    id: 'role_instructor',
    name: 'インストラクター',
    description: '予約・顧客・問診の確認と当日の乗船名簿受付を担当（予約変更・顧客編集は制限）',
    color: '#059669',
    permissions: [
      'reservations.read',
      'customers.read',
      'questionnaires.read',
      'questionnaires.write',
      'roster.read',
      'roster.write',
    ],
    isSystem: false,
    isAdmin: false,
    sortOrder: 30,
  },
  {
    id: DEFAULT_STAFF_ROLE_ID,
    name: 'スタッフ',
    description: '予約・顧客・問診・名簿の通常業務を担当（スタッフ管理・役職設定は不可）',
    color: '#64748b',
    permissions: [...DEFAULT_STAFF_PERMISSIONS],
    isSystem: true,
    isAdmin: false,
    sortOrder: 40,
  },
]

const PERMISSION_SET = new Set<string>(ALL_PERMISSIONS)

export function isPermissionKey(value: unknown): value is PermissionKey {
  return typeof value === 'string' && PERMISSION_SET.has(value)
}

/** 未知の権限キーを除外し、重複をなくした配列を返す。 */
export function normalizePermissions(input: unknown): PermissionKey[] {
  if (!Array.isArray(input)) return []
  const unique = new Set<PermissionKey>()
  for (const item of input) {
    if (isPermissionKey(item)) unique.add(item)
  }
  return ALL_PERMISSIONS.filter((key) => unique.has(key))
}

export function isValidRoleName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 40
}

export function isValidRoleDescription(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200
}

export function isValidRoleColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())
}

/** ユーザーが指定した権限を持っているか判定する。 */
export function hasPermission(
  subject: { role?: 'admin' | 'staff'; permissions?: readonly PermissionKey[] } | null | undefined,
  permission: PermissionKey,
): boolean {
  if (!subject) return false
  if (subject.permissions) return subject.permissions.includes(permission)
  if (subject.role === 'admin') return true
  return DEFAULT_STAFF_PERMISSIONS.includes(permission)
}

/** 複数権限のうちいずれか1つでも持っているか判定する。 */
export function hasAnyPermission(
  subject: { role?: 'admin' | 'staff'; permissions?: readonly PermissionKey[] } | null | undefined,
  permissions: readonly PermissionKey[],
): boolean {
  return permissions.some((permission) => hasPermission(subject, permission))
}

/** 予約削除権限（オーナー・店長：staff.manage と reservations.write の両方を持つ役職）。 */
export function canDeleteReservation(
  subject: { role?: 'admin' | 'staff'; permissions?: readonly PermissionKey[] } | null | undefined,
): boolean {
  return hasPermission(subject, 'staff.manage') && hasPermission(subject, 'reservations.write')
}
