# 🤿 沖ダイブ・パートナー

ダイビングショップ運営支援 Web アプリ — Next.js 16 + JWT 認証 + Google Sheets

---

## クイックスタート（チームメンバー向け）

前提: **Node.js 24 LTS**（`.nvmrc` 参照）と Git。開発・CI・本番を24系にそろえてください。

```bash
git clone <このリポジトリのURL>
cd oki-dive-partner

# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1

# Mac / Linux / WSL / Git Bash
bash scripts/setup.sh

npm run dev   # → http://127.0.0.1:3030
```

セットアップスクリプトは「依存インストール → `.env.local` 作成 → `SESSION_SECRET` 自動生成 → 型チェック」まで自動で行います。DBを使わないローカル確認では `.env.local` の `STAFF_CREDENTIALS` に自分のログイン用メール:パスワードを設定できます。

**Google Sheets の設定は不要で開発を始められます** — 未設定の場合は `data/*.json` へのローカル保存＋モックデータで全画面が動作します。

PostgreSQLを主保存先にする手順は [PostgreSQL主保存先への移行計画](docs/postgres-primary-plan.md) を参照してください。

WindowsでローカルPostgreSQLを使う場合は、Docker Desktopを起動し、通常のセットアップで`.env.local`の認証設定を済ませてから `powershell -ExecutionPolicy Bypass -File scripts\dev-postgres.ps1` を実行します。起動時に入力したDBパスワードはリポジトリへ保存しません。アプリは`DATA_STORE=postgres`、`SHEETS_SYNC_ENABLED=false`で起動します。DBだけ起動・移行する場合は`-MigrateOnly`を付けます。既存JSONの取込は自動実行せず、`-ImportSource json -LocalDataDir <JSON保存先>`でドライラン、確認後に`-Apply`で投入できます。Dockerのデータは`compose.dev.yml`の名前付きボリュームに保持されるため、次回も同じDBパスワードを入力してください。

詳しいセットアップ手順は [docs/07_MVP版セットアップ手順書.md](docs/07_MVP版セットアップ手順書.md) を参照してください。設計資料（要件定義書・基本設計書・DB設計・詳細設計・画面遷移図）は [docs/](docs/) に同梱しています。開発規約は [CLAUDE.md](CLAUDE.md) を参照してください。

Git / GitHub が初めてのメンバーは [docs/00_GitHub初心者ガイド.md](docs/00_GitHub初心者ガイド.md) から読んでください。

**AI（Claude Code 等）を使って開発するメンバーは、必ず [docs/06_AI開発ガイド.md](docs/06_AI開発ガイド.md) を先に読んでください**（プロジェクトへの設定方法・ブランチの切り方・AI への指示のコツ・禁止事項をまとめています）。

---

## 手動セットアップ

```bash
cd oki-dive-partner
npm install
cp .env.local.example .env.local   # 下記を参考に値を設定
npm run dev                         # → http://127.0.0.1:3030
```

---

## 環境変数の設定（`.env.local`）

### スタッフ認証（必須）

DB未接続のローカル確認では外部サービス不要です。`.env.local` の `STAFF_CREDENTIALS` は移行前の互換ログインとして利用します。開発環境でPostgreSQLが未起動の場合、登録したスタッフは`data/staff-users.json`へ保存されます。本番のスタッフ登録はPostgreSQLを使用します。

```env
# パイプ | で複数スタッフを追加可能
STAFF_CREDENTIALS=staff@okidive.com:your_password|admin@okidive.com:admin_pass

# JWT 署名キー（32バイト以上のランダム文字列）
SESSION_SECRET=replace_with_random_hex

# STAFF_CREDENTIALSからDBへ移行する最初の管理者
STAFF_ADMIN_EMAIL=admin@okidive.com

# メール送信（本番推奨: クライアント独自ドメイン認証済みの Resend）
RESEND_API_KEY=re_your_api_key
EMAIL_FROM=沖ダイブ・パートナー <noreply@example.com>
# 任意: 返信先・店舗名・問い合わせ先（メール本文フッターに表示）
# EMAIL_REPLY_TO=info@example.com
# SHOP_NAME=沖ダイブ・パートナー
# SHOP_CONTACT_INFO=TEL 098-000-0000 / info@example.com
APP_BASE_URL=http://127.0.0.1:3030
```

`SESSION_SECRET` の生成：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### スタッフ認証設定の書式とエラー

- `STAFF_CREDENTIALS` は `メール:パスワード` を `|` で区切って指定します。最初の `:` がメールとの区切りで、パスワード内の `:` は全体を照合します。`|` は区切り文字のためパスワードには使えません。
- 設定側のメール・パスワードの前後空白は除去します。入力したパスワードはそのまま照合します。
- 空エントリ、区切りがないエントリ、メール・パスワードが空のエントリは除外します。有効な組が0件ならログインAPIは503を返し、セッションを発行しません。
- 不正JSON、項目の省略・型不正・空文字・空白だけの入力は400、資格情報の不一致は401になります。失敗時にはセッションを新規発行しません。
- 正しい署名でもメールが空・欠落・型不正のJWTは拒否します。

旧実装ではパスワード内の2個目以降の `:` が切り捨てられていました。今後は設定したパスワード全体でログインしてください。

### スタッフアカウント

PostgreSQLを設定してからマイグレーションを実行し、初期管理者でログインすると、画面上の「スタッフ管理」でスタッフの承認・権限変更ができます。スタッフはログイン画面の「アカウント作成」から登録し、管理者が承認するとログインできます。

```bash
npm run db:migrate
```

最初の管理者（オーナー）は次のどちらかで作成します。

- **登録画面から作る：** `ADMIN_SETUP_CODE`（16文字以上）を設定すると、有効なオーナーが1人もいない間だけ、ログイン画面の「アカウント作成」に「初期設定コード」欄が表示されます。正しいコードを入力して登録すると、承認済みのオーナーとして作成され、そのままログインできます。オーナーができると欄は表示されなくなります。
- **環境変数から移行する：** `STAFF_CREDENTIALS` と `STAFF_ADMIN_EMAIL` に同じ既存管理者のメールアドレスを設定してログインすると、そのアカウントがscryptハッシュ付きで `staff_users` へ移行され、以後はDBのアカウントを使用します。

スタッフはログイン画面で氏名・希望役職・メールアドレス・12文字以上のパスワードを登録し、管理者がスタッフ管理画面の「承認待ち」欄で役職を確認して承認します。

- 登録したアカウントは希望役職のみ記録され、承認されるまで権限は付与されずログインできません。管理者が承認時に付与する役職を決定します。
- 登録画面の希望役職にオーナーは表示しません。オーナー権限を付与できるのは既存のオーナーだけです（例外は上の初期設定コードによる最初の1人）。
- 登録の回数は、全体で1時間に30回まで、Vercel上では同じ送信元から1時間に5回までに制限しています。入力ミスは回数に数えません。
- 管理者はスタッフの承認・却下（承認待ちの削除）、役職変更、停止・再開、およびカスタム役職の作成・編集・削除ができます。
- 最後に残った有効なオーナーは停止・降格できません。
- `RESEND_API_KEY`、`EMAIL_FROM`、`APP_BASE_URL`を設定すると、承認時に登録メールアドレス・役職・ログインURLを含む案内メールを送信します。パスワードは安全上送信しません。未設定・送信失敗時も承認は完了し、画面に警告を表示します。
- `STAFF_CREDENTIALS` と `STAFF_ADMIN_EMAIL` は移行完了後に、`ADMIN_SETUP_CODE` はオーナー作成後に本番環境から削除してください。パスワードの平文をリポジトリへ保存しないでください。

実装の認証境界とAPI一覧は [スタッフ認証仕様](docs/security/staff-auth.md) を参照してください。

### 認証の仕組み

```
POST /api/auth  { email, password }
  → staff_usersのscryptハッシュと照合（初回のみSTAFF_CREDENTIALSから移行）
  → 一致したら JWT を生成し HTTP-only Cookie（odp_session）にセット
  → Next.js Middleware がすべてのページリクエストで Cookie を検証
  → 無効なら /login にリダイレクト
```

ブラウザを閉じても 7 日間ログイン状態が維持されます（Cookie の maxAge）。

### Google Sheets API（オプション）

設定しない場合、API ルートはモックデータを返して動作します（ローカル開発向け）。

1. [Google Cloud Console](https://console.cloud.google.com) でプロジェクトを開く
2. **API とサービス → Google Sheets API** を有効化
3. **IAM → サービスアカウント**を作成 → 鍵を JSON でダウンロード
4. 対象スプレッドシートをサービスアカウントのメールに「編集者」で共有

```env
GOOGLE_SERVICE_ACCOUNT_EMAIL=your-sa@your-project.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_SPREADSHEET_ID=1ABC...  # スプレッドシート URL に含まれる ID
GOOGLE_DATASTORE_LOCK_PROJECT_ID=your-lock-project
```

Sheetsへの書き込みはFirestoreの分散ロックを使用します。ロックには5分の有効期限があり（`STORE_LOCK_LEASE_MS` で変更可。下限60秒。ロックを待つ時間は `STORE_LOCK_WAIT_MS`、既定10秒）、処理の異常終了で解除されずに残ったロックは、期限後の書き込みで自動的に引き継がれます（ローカルJSONの `data/.write-lock` も同じ）。期限はサーバー処理の最大実行時間より長くしてください。同じスプレッドシートを利用する全インスタンスで同じロックプロジェクトを指定してください。設定方法と障害復旧は [レビュー修正・移行手順](docs/reviews/2026-10-06-review-fixes.md) を参照してください。

### スプレッドシートの初期化・移行

この保守APIは `npm run dev` で起動した開発環境専用です。必要なバックアップと設定を確認し、`.env.local` の `ENABLE_SHEETS_SETUP=true` を明示的に設定してサーバーを再起動してください。ログイン後、同じブラウザーの開発者コンソールから `fetch('/api/setup', { method: 'POST' })` で実行できます。作業後は設定をfalseへ戻してください。

```
POST http://127.0.0.1:3030/api/setup
```

スタッフとしてログインしたセッションでPOSTすると、「予約」「問診票」「顧客台帳」「名簿」を初期化・移行します。既存シートは複製してバックアップし、ヘッダー名を使って全行を移行します。予約データでは `diveDate` を日付の正準フィールドとして扱い、旧 `date` / `course` / `phone` / `notes` 列も読み替えます。ステータスは旧文字列と `STS-01`〜`STS-06` を保存値のまま扱います。既存予約にはスタッフが予約一覧を開いた際に問診URL用トークンを発行します。参加者状態・交代枠・受付保留、予約の店舗連絡履歴、顧客の個人情報対応履歴を使う前に該当シートの追加列を移行してください。GETではデータを変更しません。更新前に保存した予約QRは問診ページを開けないため、新しい問診URLを参加者へ共有してください。運用開始前に [レビュー修正・移行手順](docs/reviews/2026-10-06-review-fixes.md) を確認してください。

**本番では `ENABLE_SHEETS_SETUP=true` でも実行できません。** 未認証は401、認証済みでも本番または無効設定なら404です。本番用Sheetsの保守は、バックアップを確認したうえで、設定を限定したローカルの開発環境から明示的に行ってください。

### 公開予約の受付メール

公開API（予約・問診・キャンセル申請・受付QR）には回数制限があります。公開予約は、同じ送信元から1時間に10件・同じメールアドレスの申し込みは24時間に5件まで（実際にできた予約の数。入力ミスや同じ Idempotency-Key の再送は数えない）で、超えると429を返し、保存もメール送信もしません。受付メールは全体で1時間に120通までで、超えた分は予約を受け付けたうえでメールだけを送らずに保留します（Outboxに `dead_letter`・`lastError=HELD_BY_RATE_LIMIT` で記録。スタッフが受付メールの再送で送れます）。攻撃でこの上限を使い切られても、予約の受付は止まりません。問診・キャンセル申請・受付QRは同じ送信元から1時間に600回までです。お名前にURLやメールアドレスのような文字列（`/` `:` `@`、ドメイン名の形）は入力できません。送信元ごとの制限は送信元IPを信頼できるVercel上だけで働きます。`DATA_STORE=postgres` では `022_public_rate_limits.sql` を適用し、全インスタンス共通でDBで数えます（それ以外はプロセス内メモリ）。適用し忘れてテーブルがない間は、受付を止めずに警告を出し、プロセス内メモリで数えます。

公開予約フォームは `Idempotency-Key` を付けて予約を保存し、受付メールをOutboxに登録します。メール送信失敗時も予約は保持し、次のcronで再試行します。送信内容に問診URLや管理画面URLは含めません。

運用前に使用中のデータ保存先を確認してください。`DATA_STORE=postgres` の場合は `npm run db:migrate` で `008_reservation_email.sql` を適用します。Sheetsが主ストアの場合は予約シートと受付メールシートの移行が必要です。開発環境のスタッフ用 `POST /api/setup` はバックアップ後に実行できます。本番Sheetsでは、前述の手順で本番データを安全に保守できる環境を用意してから移行してください。移行前に新しいコードを展開すると、予約保存が失敗する可能性があります。

`RESEND_API_KEY`、`EMAIL_FROM`、`CRON_SECRET` を設定し、スケジューラーから `GET /api/cron/reservation-emails` を定期的に呼び出します。リクエストには `Authorization: Bearer <CRON_SECRET>` を付けます。再送が必要な場合は、スタッフとして `POST /api/reservations/email-retry` に `{ "reservationId": "R-..." }` を送信します。cronを設定しない間、受付メールはOutboxに留まり送信されません。

### PostgreSQL 移行前の未完了問診の確認

旧データの取込では参加者状態・交代枠・受付保留を引き継ぎます。ドライランで `pending_submission_requires_completion_before_import` が出た場合は、次の手順で対象を確認します。

1. `npm run db:import-legacy -- --source=json --inspect-pending` を実行します。Sheets の場合は `--source=sheets` を指定します。移行先DBは不要です。診断には未完了票・予約・未消費交代元候補のIDと除外を妨げる条件が表示されます。同じ予約の候補だけでは交代枠の対応関係を確定できません。
2. スタッフが受付記録と照合し、再送できる票は移行元で同じ送信を完了します。交代先IDが記録されず再送が409になる場合は、照合で交代先を特定できたときだけ、書き込み停止とバックアップのうえ承認済みの保守作業で交代元の `replacementUsedByQuestionnaireId` を補完し、元ストアで再送します。照合できない場合は誤った交代枠を消費しないよう次の手順で判断します。
3. 移行元の受付待ちを処理してから書き込みを止め、アクセス制限された元データのバックアップを保存します。受付待ちは取込対象外です。有効な受付待ちや期限を判定できない受付待ちから参照される票は除外できません。担当者が未完了票を移行対象から除外すると判断し、診断の `blockers` が空なら、ドライランに `--exclude-pending-questionnaire=M-0002` のように問診票IDを明示します。複数の場合はこの指定をIDごとに繰り返します。予約・交代枠・名簿・来店実績との関連がある票は除外できないため、元の記録を照合したうえで移行元を復旧します。
4. ドライランの除外IDと検証結果を確認します。移行先のアプリも停止してから、同じ指定に `--apply` を付けます。除外した回答は元データに保管し、PostgreSQL には問診票IDと予約IDだけを記録します。将来の問診でこのIDを再利用しません。移行後に参加者の提出が必要なものは、移行先の有効な問診URLを使ってもらいます。

旧版ですでに PostgreSQL へ取り込んだ未完了票は、スタッフ画面「問診票」の「提出未完了」から確認できます。当該予約の受付期間内であれば、問診と予約の編集権限を持つスタッフが「再提出用リンクを発行」を選び、当該参加者へ案内します。元の回答は未完了の記録として残り、新しい回答だけが提出完了として扱われます。

### 問診下書きの期限削除

PostgreSQL またはローカル JSON で問診の一時保存を提供する場合は、運用開始前に `CRON_SECRET` を設定し、スケジューラーから `POST /api/cron/questionnaire-drafts` を5分ごとに呼び出します。リクエストには `Authorization: Bearer <CRON_SECRET>` を付けます。下書きは再開期限を過ぎると復元できなくなり、次に成功した定期実行で保存先から削除されます。定期実行の失敗を監視してください。ローカル JSON の場合は下書きを保存したインスタンスで実行します。定期実行は共有書き込みロックの取得後に、下書き専用の残留一時ファイルも回収します。プロセスの異常終了でロックが残った場合は、[既存のロック復旧手順](docs/reviews/2026-10-06-review-fixes.md#ロック障害の復旧)で復旧してから定期処理を再実行してください。

### スタッフAPIの認証

顧客・予約・問診・名簿・問診URL発行/失効・setupの全操作は、各ハンドラーの先頭で共通の `requireStaffSession()` を実行します。proxyが実行されなくても、未認証はデータ取得・更新・ロックの前に401のJSONで拒否します。署名鍵の設定不備は503です。個人情報を含むスタッフAPIの応答には `Cache-Control: no-store` を設定します。

公開予約・公開問診・受付QRにはスタッフのログインを要求せず、従来の予約トークン検証を維持します。cronは独立した `CRON_SECRET` のBearer認証で保護します。保護画面の未認証アクセスはログインへ誘導します。[認証仕様と検証](docs/security/staff-api-auth.md)

### Google Forms予約の自動取込（任意）

Google Formの回答先を、`GOOGLE_SPREADSHEET_ID` で指定した同じスプレッドシートに設定し、回答タブ名を `.env.local` の `GOOGLE_FORM_RESPONSES_SHEET` に指定します（既定値は `フォームの回答 1`）。回答先を別ファイルにする場合は、フォーム回答ファイルのIDを `GOOGLE_FORM_SPREADSHEET_ID` に指定してください。

スタッフがダッシュボードまたは予約一覧を開くと、回答タブの新しい行を自動的に読み取り、`予約` シートへ `STS-01（予約受付）` として追加します。回答行から作った固定IDで重複取込を防ぎ、スタッフが「確定する」を押すと `STS-03（確定）` に更新されます。フォームの見出しが標準名（希望日・希望時間・コース・お名前・人数・電話番号・備考）と異なる場合は、`GOOGLE_FORM_HEADER_MAP` に対応関係をJSONで指定してください。

この方式はスタッフ画面の予約一覧取得時に同期するため、サーバー側の常駐ジョブやGASは不要ですが、スタッフ画面を開いていない間は次回の一覧取得時に取り込まれます。

---

## デプロイ（Vercel 推奨）

```bash
npx vercel
```

Vercel ダッシュボード → Settings → Environment Variables で以下を設定：

| 変数名 | 値 |
|---|---|
| `STAFF_CREDENTIALS` | `staff@okidive.com:pass\|staff2@okidive.com:pass2` |
| `STAFF_ADMIN_EMAIL` | 初回移行する管理者メール |
| `ADMIN_SETUP_CODE` | 最初のオーナーを登録画面から作るための初期設定コード（16文字以上。オーナー作成後は削除可） |
| `DATABASE_URL` | PostgreSQL接続URL |
| `DATA_STORE` | 主保存先をPostgreSQLにする場合は`postgres` |
| `SESSION_SECRET` | ランダム 32 バイト hex |
| `RESEND_API_KEY` | Resend APIキー |
| `EMAIL_FROM` | Resendで認証済みの送信元 |
| `EMAIL_WEBHOOK_URL` | 問診メールをGoogle Apps Script（Gmail）経由で送る場合のHTTPS Webhook URL（任意） |
| `EMAIL_WEBHOOK_SECRET` | `EMAIL_WEBHOOK_URL` 用の共有シークレット（任意） |
| `CRON_SECRET` | Sheets同期・受付メール送信・問診下書き期限削除のcron認証キー |
| `APP_BASE_URL` | メール内ログインリンクとスタッフ登録用URLのベースURL（本番では必須。未設定時はリクエスト元のURL） |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | サービスアカウントのメール |
| `GOOGLE_PRIVATE_KEY` | `"-----BEGIN PRIVATE KEY-----\n..."` |
| `GOOGLE_SPREADSHEET_ID` | スプレッドシート ID |
| `SHEETS_SYNC_ENABLED` | PostgreSQLからSheetsへ同期する場合だけ`true` |

### 郵便番号からの住所入力

問診票と顧客の登録・編集画面は、郵便番号（7桁）を入力すると住所を自動で入れます。利用者のブラウザから [zipcloud の郵便番号検索API](https://zipcloud.ibsnet.co.jp/doc/api) に問い合わせます。**送るのは郵便番号だけ**で、氏名や健康情報、問診URLは送りません。検索できない場合も手入力できます。

### PostgreSQL の統合テスト

名寄せ・本人確認の SQL と同時実行は、実際の PostgreSQL で確かめます（Docker が必要）。

```
npm run test:postgres
```

使い捨ての Postgres 16 を起動してテストし、終わったら削除します。開発用のDBには触れません。詳しくは `docs/12_顧客照合と台帳更新ルール.md` の「6. テスト」を参照してください。

### GitHub Actions による自動チェック

`.github/workflows/ci.yml` により、`main` 向けのPull Requestと`main`へのpushで、次の処理を自動実行します。

1. `.nvmrc` に記載したNode.jsのセットアップ
2. `npm ci` による依存関係のインストール
3. `npm run lint` によるLint
4. `npm run typecheck` による型チェック
5. `npm test` による回帰テスト
6. `npm run test:postgres` による PostgreSQL の統合テスト
7. `npm run build` による本番ビルド確認
8. `npm run test:security` による使い捨てJSONデータでのHTTP検証

GitHubリポジトリの **Settings → Branches** で、`main`へのマージ条件にActionsのジョブ **Lint, typecheck, and build** を必須チェックとして追加すると、チェックに失敗した変更のマージを防止できます。

Vercelを利用する場合は、VercelプロジェクトのGitHub連携を有効にすると、`main`へのマージ後の本番デプロイも自動化できます。Vercelの環境変数はActionsに置かず、Vercel側で管理してください。

---

## ファイル構成

```
src/
├── app/
│   ├── api/
│   │   ├── auth/route.ts           ← POST ログイン / DELETE ログアウト / GET 現在ユーザー
│   │   ├── auth/register/          ← スタッフ登録申請（管理者の承認待ちで作成）
│   │   └── auth/staff/             ← 管理者向けスタッフ承認・権限・停止管理
│   │   ├── reservations/route.ts   ← 予約 CRUD（Google Sheets）
│   │   ├── questionnaires/route.ts ← 問診票 CRUD
│   │   ├── customers/route.ts      ← 顧客台帳 CRUD
│   │   └── setup/route.ts          ← バックアップ付きスキーマ移行（POST）
│   ├── login/                      ← ログイン / スタッフ登録画面
│   ├── staff/                      ← 管理者向けスタッフ管理画面
│   ├── dashboard/                  ← 予約サマリー + 海況
│   ├── reservations/               ← 予約一覧・登録
│   ├── questionnaire/[id]/         ← 問診票入力（ダイバー向け・認証不要）
│   ├── questionnaire/scan/         ← QR 読取（スタッフ向け）
│   └── customers/[id]/             ← 顧客詳細・ガイドメモ
├── lib/
│   ├── session.ts       ← JWT 生成・検証・認証情報照合（jose）
│   ├── authContext.tsx  ← Auth 状態管理（useAuth）
│   ├── auth.ts          ← login() / logout() クライアント関数
│   ├── sheets.ts        ← Google Sheets API クライアント（サーバーサイド）
│   ├── api.ts           ← クライアント側 fetch 関数
│   ├── mockData.ts      ← フォールバック用モックデータ
│   └── weather.ts       ← 気象庁オープンデータ（沖縄）
├── proxy.ts              ← Node.js Proxy：画面のログイン誘導とAPIの401応答
└── types/index.ts        ← 型定義
```

---

## データフロー

```
ブラウザ（React ページ）
  ↓ fetch("/api/reservations")  ※ Cookie 自動送信
Next.js API Route
  ↓ googleapis（サーバーサイドのみ）
Google Sheets（予約シート）
```

認証フロー：

```
POST /api/auth { email, password }
  → staff_usersのscryptハッシュ照合（初回のみSTAFF_CREDENTIALSから移行）
  → createSessionToken()（JWT 生成）
  → HTTP-only Cookie にセット（odp_session）

以降のリクエスト:
  → proxy.ts が Cookie を検証
  → スタッフAPIはハンドラーでも requireStaffSession() を実行
  → 無効ならAPIは401のJSON、画面は /login にリダイレクト
```

