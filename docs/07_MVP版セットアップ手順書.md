# 07. MVP版セットアップ手順書

沖ダイブ・パートナー MVP 版（お店側＋お客様側）をローカルで動かすまでの手順書です。
所要時間の目安: **約10分**

---

## 1. MVP版の構成

1つの Next.js アプリに「お店側」と「お客様側」の両方の画面が含まれています。

| 区分 | URL | 認証 | 内容 |
|------|-----|------|------|
| お客様側 | `/booking` | 不要 | 予約申し込みフォーム |
| お客様側 | `/questionnaire/[id]` | 不要（QR経由） | 問診票の入力 |
| お店側 | `/login` | — | スタッフログイン |
| お店側 | `/dashboard` | 必要 | ダッシュボード（未確定申込・海況・今日の予約） |
| お店側 | `/reservations` | 必要 | 予約管理（確定・追加・一覧） |
| お店側 | `/customers` | 必要 | 顧客管理 |
| お店側 | `/questionnaire/scan` | 必要 | 問診票QRスキャン |

**Google Sheets の設定は不要で動きます。** 未設定の場合、データは `data/*.json` にローカル保存され、モックデータで全画面が動作します（MVP版はこのモードで十分です）。

---

## 2. 前提条件

- **Node.js 24 LTS**（`node -v` と `.nvmrc` で確認。CI・本番も24系に統一）
- **Git**

---

## 3. セットアップ手順

### 3-1. リポジトリを取得

```bash
git clone https://github.com/IIINATSUIII/project-umibudou.git
cd project-umibudou
```

### 3-2. セットアップスクリプトを実行

依存インストール → `.env.local` 作成 → `SESSION_SECRET` 自動生成 → 型チェック まで自動で行われます。

```bash
# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1

# Mac / Linux / WSL / Git Bash
bash scripts/setup.sh
```

### 3-3. スタッフログイン情報を設定

`.env.local` を開き、`STAFF_CREDENTIALS` に自分のログイン用メール:パスワードを設定します。

```bash
# 書式: "メール:パスワード"（複数人は | 区切り）
STAFF_CREDENTIALS=staff@okidive.com:test1234
```

> `.env.local` は Git 管理外です。**絶対にコミットしないでください。**

### 3-4. 開発サーバーを起動

```bash
npm run dev
```

→ http://localhost:3000 が開けば成功です（ログイン画面にリダイレクトされます）。

---

## 4. 動作確認（お客様側 → お店側の一連の流れ）

1. **お客様側**: http://localhost:3000/booking を開き、希望日・コース・名前・人数・電話番号を入力して申し込む
2. **お店側**: http://localhost:3000/login で 3-3 で設定したメール・パスワードでログイン
3. ダッシュボードに「🔔 未確定の申し込み」として 1 の申し込みが表示されることを確認
4. 「✓ 確定する」を押すと予約として確定され、予約管理（/reservations）に反映される

ここまで動けばセットアップ完了です。

---

## 5. Google Sheets 連携（任意・本番運用時のみ）

MVP の動作確認には不要です。実データを Google Sheets に保存したい場合のみ、`.env.local` に以下を設定します。

```bash
GOOGLE_SERVICE_ACCOUNT_EMAIL=your_sa@your_project.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_SPREADSHEET_ID=your_spreadsheet_id
```

- サービスアカウントの作成手順・シート構成は [03_基本設計書_DB設計編.md](03_基本設計書_DB設計編.md) を参照
- 未設定の間は自動的にローカル保存（`data/*.json`）にフォールバックします

## 6. 本番メール送信設定（任意・納品時必須）

お客様向けの予約受付メール・問診票 URL 案内・問診完了控え・スタッフ承認メールを有効にする場合は、**クライアント所有の独自ドメインを Resend で認証**し、次の環境変数を設定します。

```env
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxxxxxxx
EMAIL_FROM="沖ダイブ・パートナー <noreply@example.com>"
# 任意（返信先・件名の店舗名・本文末尾の問い合わせ先）
EMAIL_REPLY_TO=info@example.com
SHOP_NAME=沖ダイブ・パートナー
SHOP_CONTACT_INFO="TEL 098-000-0000 / info@example.com"
CRON_SECRET=ランダムな長い文字列
```

### 本番納品時のドメイン認証・切り替え手順
1. クライアント名義の Resend アカウントで送信元ドメイン（例: `example.com`）を追加し、DNS に **SPF / DKIM / DMARC** レコードを設定して認証（Verified）を完了する。
2. テスト送信を行い、Gmail 受信画面の「メッセージのソースを表示」で `Authentication-Results` が `spf=pass` / `dkim=pass` / `dmarc=pass` になっていることを確認する。
3. 本番環境（Vercel 等）の環境変数から開発・暫定用の `EMAIL_WEBHOOK_URL` / `EMAIL_WEBHOOK_SECRET` を削除し、開発者個人の Google Apps Script（GAS）デプロイも停止・削除する（※ `RESEND_API_KEY` と `EMAIL_FROM` が設定されている場合はコード側でも Resend を優先します）。

Google Sheets構成では、設定後にスタッフ認証済みで `POST /api/setup` を実行し、「予約受付メール」シートを追加します。`POST /api/cron/reservation-emails` を外部スケジューラーから `Authorization: Bearer ${CRON_SECRET}` 付きで定期実行してください。

送信失敗はOutboxへ記録し、最大12回まで指数バックオフで自動再送します。12回失敗した場合はデッドレター化され、`POST /api/reservations/email-retry` に予約IDを渡して手動再送できます。

---

## 7. トラブルシューティング

| 症状 | 対処 |
|------|------|
| `npm run dev` でエラー | Node.js のバージョンを確認（24 LTS必須）。`npm ci` で固定済み依存を入れ直す |
| ログインできない | `.env.local` の `STAFF_CREDENTIALS` の書式（`メール:パスワード`）を確認し、サーバーを再起動 |
| ポート 3000 が使用中 | `npm run dev -- -p 3001` で別ポートを指定 |
| 画面にデータが出ない | Sheets 未設定なら正常（モックデータ＋ `data/*.json` 保存で動作）。`data/` フォルダの中身を確認 |

---

## 8. 関連ドキュメント

- [00_GitHub初心者ガイド.md](00_GitHub初心者ガイド.md) — Git / GitHub が初めての人向け
- [01_要件定義書.md](01_要件定義書.md)
- [02_基本設計書.md](02_基本設計書.md)
- [05_画面遷移図.md](05_画面遷移図.md)
- [06_AI開発ガイド.md](06_AI開発ガイド.md) — AI（Claude Code 等）で開発する人は必読
