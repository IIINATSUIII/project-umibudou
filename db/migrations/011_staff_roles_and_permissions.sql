-- Issue #103: カスタム役職（ロール）と細粒度権限、およびアカウント作成時の希望役職。
-- 既存の staff_users.role ('admin' | 'staff') は後方互換と「最後のオーナー保護」のため維持し、
-- 詳細な権限は staff_roles.permissions で管理する。

CREATE TABLE IF NOT EXISTS staff_roles (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '#64748b',
  permissions text[] NOT NULL DEFAULT '{}',
  is_system boolean NOT NULL DEFAULT false,
  is_admin boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO staff_roles (id, name, description, color, permissions, is_system, is_admin, sort_order)
VALUES
  (
    'role_owner',
    'オーナー',
    '店舗の全機能・スタッフ管理・役職設定を行える最高権限ロール（削除不可）',
    '#d97706',
    ARRAY[
      'reservations.read', 'reservations.write',
      'customers.read', 'customers.write',
      'questionnaires.read', 'questionnaires.write',
      'roster.read', 'roster.write',
      'staff.manage', 'roles.manage'
    ],
    true,
    true,
    10
  ),
  (
    'role_manager',
    '店長',
    '日々の予約・顧客・問診・名簿の運用と、スタッフの承認・管理を担当',
    '#0284c7',
    ARRAY[
      'reservations.read', 'reservations.write',
      'customers.read', 'customers.write',
      'questionnaires.read', 'questionnaires.write',
      'roster.read', 'roster.write',
      'staff.manage'
    ],
    false,
    false,
    20
  ),
  (
    'role_instructor',
    'インストラクター',
    '予約・顧客・問診の確認と当日の乗船名簿受付を担当（予約変更・顧客編集は制限）',
    '#059669',
    ARRAY[
      'reservations.read',
      'customers.read',
      'questionnaires.read', 'questionnaires.write',
      'roster.read', 'roster.write'
    ],
    false,
    false,
    30
  ),
  (
    'role_staff',
    'スタッフ',
    '予約・顧客・問診・名簿の通常業務を担当（スタッフ管理・役職設定は不可）',
    '#64748b',
    ARRAY[
      'reservations.read', 'reservations.write',
      'customers.read', 'customers.write',
      'questionnaires.read', 'questionnaires.write',
      'roster.read', 'roster.write'
    ],
    true,
    false,
    40
  )
ON CONFLICT (id) DO NOTHING;

ALTER TABLE staff_users
  ADD COLUMN IF NOT EXISTS role_id text REFERENCES staff_roles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS requested_role_id text REFERENCES staff_roles(id) ON DELETE SET NULL;

UPDATE staff_users
   SET role_id = CASE WHEN role = 'admin' THEN 'role_owner' ELSE 'role_staff' END
 WHERE role_id IS NULL;

ALTER TABLE staff_users
  ALTER COLUMN role_id SET DEFAULT 'role_staff',
  ALTER COLUMN role_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS staff_users_role_id_idx
  ON staff_users (role_id);
