# Issue #126 問診票管理画面の切り離し — 市場調査と実装計画

作成日: 2026-12-04
対象 Issue: #126「QR受付画面と問診票確認画面を切り離し、問診票単体の管理画面を実装する」

> **実装時の変更（2026-12-04）**
> - 一覧用APIは `?view=summary` ではなく、独立したルート `GET /api/questionnaires/summary` にした（`staffApiAuth.test.ts` の認証分類に1ルートとして載せるため）。`?id=` で1件に絞れ、詳細画面のダイブ日・コース表示にも使う。
> - Issue の受け入れ条件をまとめて満たすため、§5 の3本は1つのPRで実装した。
> - UI は main の現行デザイン（Tailwind）で作成した。UI刷新（PR #127）の取り込みは別途。

---

## 1. 現状の整理（コード調査の結果）

`src/app/questionnaire/scan/page.tsx`（約860行）に、次の責務が1ファイルで混在している。

| 責務 | 主な実装 | 切り離し後の置き場所 |
|---|---|---|
| カメラQR読取・手動照合 | `startCamera` / `lookup` / `manualSearch` | QR受付画面に残す |
| スマホからの受付待ち・店舗スマホ準備 | `CheckinInbox` / `MobileCheckinSetup` | QR受付画面に残す |
| 名簿へ追加（受付） | `handleAdd` / `visitCountGuide` | QR受付画面に残す（詳細画面にも置くかは §4.4） |
| 本人確認（台帳反映・新規登録） | `submitResolution` / `resolveExistingCustomer` / `registerAsNewCustomer` | 共通部品に切り出し、問診票詳細へ |
| 顧客の付け替え（#107） | `openReassignPanel` / `handleReassign` | 共通部品に切り出し、問診票詳細へ |
| 健康の要注意表示・回答内容表示 | `HEALTH_FLAGS` / `I` コンポーネント | `src/lib` と共通部品に切り出す |
| スタッフ確認（許可書・状態・メモ） | `StaffQuestionnaireCheck`（既存部品） | そのまま再利用 |

### 調査で見つかった既存の問題（この Issue で一緒に解消できる）

1. **予約一覧の「問診確認」リンクが当日分しか開けない**
   スキャン画面は `load()` で「ダイブ日が今日の予約」に紐づく問診だけを読み込み、`?id=` はその中から探す（`page.tsx:98-104, 174`）。そのため予約管理画面（`reservations/page.tsx:393`）から**明日以降の予約の問診確認を押すと「MSG-11：該当する問診情報が見つかりません」になる**。詳細画面を ID 直接取得（`fetchQuestionnaireById`）にすれば解消する。
2. **`questionnaires.read` だけの役職では画面が使えない**
   スキャン画面は `fetchReservations()`（`reservations.read` が必要）も同時に呼ぶため、予約閲覧権限のない役職では読み込み全体が失敗する。一覧画面では、サーバー側で予約情報（ダイブ日・コース）を結合した要約を返すようにして回避する（§4.2）。
3. **要注意項目で「高血圧」が二重表示されうる**
   `HEALTH_FLAGS` に `hypertension` と `highBloodPressure` の両方が「高血圧」で入っており、API が両方 true にするため2行出る。共通化のついでに重複を除く。

### 前提として確認が必要なこと

- **UI刷新ブランチ（`feat/ui-shadcn-oss-refresh`、PR #127）が main に未マージ**。Issue #128 はクローズ済みだが、`src/components/ui/*`・`AppShell` は main に存在しない。さらにこのブランチは main より 27 コミット古く、#107 の付け替え機能を含まない状態でスキャン画面を大きく書き換えている（+906行）。
  → #126 をどちらの上に作るかで、作業量とコンフリクトが大きく変わる（§6）。

---

## 2. 市場調査

### 2.1 調べたサービスと要点

| サービス / 情報源 | 種別 | 問診・同意書まわりの特徴 | 本アプリへの示唆 |
|---|---|---|---|
| Smartwaiver | 汎用電子同意書 | 「Waiver Console」で氏名・生年月日・メール・タグで検索し、期間・テンプレート・タグで絞り込む。特定の回答には赤旗（フラグ）が付くが、**フラグ付きだけを絞り込む機能は確認できなかった**。受付用キオスクアプリと管理コンソールは別画面。 | 受付（キオスク）と管理（コンソール）を分けるのは定番の構成。「要対応だけ表示」を一発でできれば差別化になる。 |
| DiversDesk | ダイビング特化 | 医療申告を事前に記入させ、医師の許可が必要な人を**来店前に**洗い出す。医師の評価書を来店日より前にアップロードして承認を受けられる。 | 一覧の初期表示を「今日以降のダイブ」にして、前日までに確認を済ませる運用を支える。 |
| Lueira | ダイビング特化 | 医療申告の適合性と**有効期限**を管理し、顧客プロフィールに紐付ける。 | 医師許可書の確認状態を一覧の列にする。有効期限管理は将来の課題（§7）。 |
| Divery | ダイビング特化 | セルフチェックインで来た新規客を「待機中」状態として置き、スタッフが処理する。 | 本アプリの「本人確認：要対応」と同じ考え方。状態で絞り込めることが重要。 |
| RaftLabs（受託開発の事例） | ダイビング特化 | 医療上の要注意をスタッフの確認待ちに回し、署名済み同意書は予約に時刻付きで紐づく。 | 要注意フラグ → スタッフ確認 → 確認済、の流れを一覧の状態として見せる。 |
| 汎用の同意書ツールに対する業界の指摘 | — | 同意書と予約が別システムだと、受付時にスタッフが両方を確認する手間が出る。受付画面に同意書の状態を直接出すべき、という指摘。 | 一覧の各行に予約（ダイブ日・コース・キャンセル申請）を一緒に出す。予約と問診が同じシステムにあるのが本アプリの強み。 |
| OMUSUBI（国内・ダイビングショップ向け予約管理） | 国内予約管理 | 予約受付・同行者情報・スタッフメモ・シフト連動。月額 11,000円（税込）から。**電子問診・同意書の機能は確認できなかった**。 | 国内では「予約＋電子問診＋健康要注意の確認」を一体で扱うサービスが少なく、ここが本アプリの差別化ポイント。 |
| WRSTC / UHMS 医療質問票（PADI 10346） | 業界標準 | 10問のうち1つでも「はい」があれば医師の評価書が必要。DAN の一般的な目安では、医師の許可はおよそ1年有効。 | 「要注意あり かつ 許可書未確認」を一覧で目立たせる。 |

### 2.2 本アプリに取り込む方針（優先度順）

1. **受付と管理を画面として分ける**（Smartwaiver のキオスクとコンソール、Divery のセルフチェックインと同じ構成）→ この Issue の本体。
2. **事前確認を前提にした一覧**：初期表示は「今日以降のダイブ」。前日までに「本人確認：要対応」「健康確認：要対応」「許可書未確認」を片付けられるようにする（DiversDesk 型）。
3. **要対応だけの絞り込み**（Smartwaiver にない機能）：状態チップで1クリックで絞り込めるようにする。
4. **予約情報との一体表示**：ダイブ日・コース・キャンセル申請の有無を同じ行に出す（予約と問診が別システムになる問題を避ける）。
5. 医師許可書の有効期限管理（Lueira 型）は顧客台帳側の機能になるため、この Issue では扱わない。

---

## 3. 画面設計

### 3.1 画面構成と URL

| 画面 | URL | 必要な権限 | 役割 |
|---|---|---|---|
| QR受付（既存・縮小） | `/questionnaire/scan` | `questionnaires.read` / `questionnaires.write` / `roster.write` のどれか（現状どおり） | 当日の QR 読取・スマホ受付待ち・店舗スマホ準備・名簿追加 |
| 問診票一覧（新設） | `/questionnaires` | `questionnaires.read` | 検索・絞り込み・事前確認 |
| 問診票詳細（新設） | `/questionnaires/[id]` | `questionnaires.read`（操作ごとに書込権限を確認） | 全項目表示・要注意・同意・本人確認・付け替え・スタッフ確認 |

**認証の境界**：`src/proxy.ts` は「公開パス以外はすべて保護」の作り。公開判定の正規表現 `^\/questionnaire\/[^/]+\/?$` は単数形の `/questionnaire/` だけに当たるので、**複数形の `/questionnaires` と `/questionnaires/[id]` は何もしなくても保護される**。ただし将来の書き換えで壊れないよう、保護されることを確認するテストを追加する。

### 3.2 問診票一覧 `/questionnaires`

- **期間タブ**：今日 ／ 今後（初期表示）／ 過去 ／ すべて（ダイブ日で判定。日付は `Asia/Tokyo`）
- **状態チップ（複数選択可）**：
  - 本人確認：要対応 ／ 確認済 ／ 台帳未紐付け
  - 健康確認（`staffCheckStatus`）：未確認 ／ 要対応 ／ 確認済
  - 要注意項目あり
  - 許可書未確認（要注意項目あり かつ `doctorClearance` が空）
  - 受付済（`qrUsed`）／未受付
- **検索**：氏名・カナ・電話番号（既存の `matchesQuestionnaire` を再利用）
- **列**：ダイブ日／氏名（カナ）／コース／本人確認／健康確認／要注意（件数バッジ）／許可書／受付／提出日時
- **並び順**：ダイブ日の昇順。同じ日の中では「要対応」を上に
- **行クリック**で詳細へ。スマホ幅ではテーブルをカード表示に切り替える
- 絞り込み条件は URL のクエリに持たせ、詳細から戻っても状態が残るようにする

### 3.3 問診票詳細 `/questionnaires/[id]`

上から次の順で並べる（PC は2列：左＝判断に必要な情報、右＝回答の全項目）。

1. ヘッダー：氏名・カナ・ダイブ日・コース・予約へのリンク・「← 一覧へ戻る」
2. キャンセル申請アラート（既存のロジックを移す）
3. 要注意項目アラート（服薬名つき）
4. 本人確認パネル（要対応のとき）／紐付け中の顧客と付け替え（確認済のとき）
5. スタッフ確認（`StaffQuestionnaireCheck` をそのまま利用）
6. 回答内容の全項目・住所・緊急連絡先・同意状況
7. 受付状態（受付済／未受付）と、当日なら「QR受付画面で受付する」への導線

データは `fetchQuestionnaireById(id)` で直接読むので、ダイブ日に関係なく開ける（§1 の問題1が解消）。

### 3.4 QR受付画面（縮小後）

- 残すもの：受付待ち（`CheckinInbox`）、店舗スマホ準備（`MobileCheckinSetup`）、カメラ読取、当日分の手動検索、照合結果の**要約**（氏名・要注意項目・同意・本人確認の状態バッジ・キャンセル申請アラート）、名簿へ追加
- 外すもの：回答の全項目表示、本人確認・付け替えの操作パネル、スタッフ確認フォーム
- 代わりに「問診票の詳細を開く」ボタン → `/questionnaires/[id]?from=scan`。詳細側は `from=scan` のとき「← QR受付へ戻る（`/questionnaire/scan?id=...`）」を出す
- 見出しを「QRコード読取・問診確認」から「QR受付」へ変更

---

## 4. 実装方針の詳細

### 4.1 ロジックと部品の切り出し

| 新しいファイル | 中身 | 元の場所 |
|---|---|---|
| `src/lib/questionnaireHealth.ts` | `HEALTH_FLAGS`（高血圧の重複を除く）、`getHealthAlerts(q)`、`needsDoctorClearance(q)` | scan/page.tsx |
| `src/lib/questionnaireListFilter.ts` | 一覧の絞り込み・並び替えの純粋関数（期間・状態・検索語） | 新規 |
| `src/components/questionnaire/QuestionnaireAnswers.tsx` | 回答の全項目・住所・緊急連絡先・同意の表示 | scan/page.tsx |
| `src/components/questionnaire/HealthAlertCard.tsx` | 要注意項目アラート | scan/page.tsx |
| `src/components/questionnaire/IdentityResolutionPanel.tsx` | 本人確認（台帳反映・新規登録）と付け替え。状態とAPI呼び出しも中に持つ | scan/page.tsx |
| `src/components/questionnaire/CancellationRequestAlert.tsx` | キャンセル申請アラート | scan/page.tsx |

`isPendingNewCustomer` / `initialCustomerId` / `visitCountGuide` も `src/lib` に移す。

### 4.2 一覧用の API

現在の `GET /api/questionnaires`（クエリなし）は、全問診の全項目（健康情報を含む）を返し、予約情報は含まない。一覧のために次を追加する。

- `GET /api/questionnaires?view=summary`
  - 権限：`questionnaires.read`（既存ハンドラーの先頭の `requirePermission` がそのまま効く）
  - 返す内容：一覧に必要な項目だけ（ID・予約ID・氏名・カナ・電話・提出日時・本人確認状態・健康確認状態・要注意件数・許可書状態・受付済）＋サーバー側で結合したダイブ日・コース名・予約状態・キャンセル申請の有無
  - 健康情報の詳細や住所は返さない（一覧で必要以上の個人情報を返さない。要件定義書のセキュリティ要求に沿う）
  - 予約の読み込みはサーバー内で行うため、`reservations.read` を持たない役職でも一覧を使える
  - 応答は `staffJson()` を使う
- 既存のハンドラーにクエリを足す形なので新しいルートは増えないが、`staffApiAuth.test.ts` に `?view=summary` の拒否テストを1件追加する

### 4.3 導線の更新

| 場所 | 変更 |
|---|---|
| `src/components/Navigation.tsx` | 「📋 問診票」→ `/questionnaires`（`questionnaires.read`）を追加。「📷 QR読取」は「QR受付」に名称変更 |
| `src/app/dashboard/page.tsx:224` | 「問診確認」→ `/questionnaires/${id}` |
| `src/app/reservations/page.tsx:393` | 同上 |
| `src/app/checkin/mobile/page.tsx:158` | 「← PC受付・問診確認へ」→「← PC受付へ」 |
| `src/lib/staffLoginDestination.ts` | ログイン後の戻り先に `/questionnaires` と `/questionnaires/[id]` を許可する（形式チェックつき） |

### 4.4 判断が必要な点（推奨案つき）

| 論点 | 推奨 | 理由 |
|---|---|---|
| 本人確認を QR受付画面でも操作できるようにするか | **詳細画面へ移し、QR受付からは「詳細を開く」で遷移** | Issue の目的（責務の分離）に沿う。部品は共通化するので、現場から要望があれば後から受付画面にも置ける |
| 詳細画面にも「名簿へ追加」を置くか | **置かない（受付は QR受付画面に一本化）** | 来店回数の加算や QR 使用済みの扱いが受付画面の流れに依存しているため。詳細には受付状態の表示と受付画面への導線だけ置く |
| 一覧を全件クライアント絞り込みにするか、サーバーでページ分けするか | **当面は全件取得＋クライアント絞り込み** | 既存の一覧 API もページ分けなしで、ショップ規模の件数なら十分。件数が増えたら `view=summary` にページ指定を足す |

---

## 5. 作業の分け方（PR 単位）

「1PR = 1機能」のルールに合わせ、壊さずに段階的に進められる3本に分ける。

### PR 1：問診票詳細画面と「問診確認」リンクの付け替え
- §4.1 の lib と部品を切り出す（スキャン画面も切り出した部品を使うように置き換え、見た目と動作は変えない）
- `/questionnaires/[id]` を新設
- ダッシュボード・予約管理の「問診確認」リンクを詳細画面へ
- テスト：`questionnaireHealth` の単体テスト（高血圧の重複が出ないこと）、`/questionnaires/xxx` が proxy で保護されること
- **効果**：明日以降の予約の問診が開けない問題がここで直る
- 受け入れ条件のうち「健康要注意確認・本人確認・スタッフ確認メモ保存が単体画面でできる」「リンクから直接開ける」を満たす

### PR 2：問診票一覧画面とメニュー追加
- `GET /api/questionnaires?view=summary` を追加（`staffApiAuth.test.ts` 更新）
- `src/lib/questionnaireListFilter.ts` と単体テスト（期間・状態・検索・並び順）
- `/questionnaires` を新設、`Navigation` に「問診票」を追加
- `staffLoginDestination` の戻り先を追加（既存テストを更新）

### PR 3：QR受付画面の縮小
- スキャン画面から本人確認・付け替え・スタッフ確認・全項目表示を外し、要約＋「詳細を開く」に置き換え
- 見出し・メニュー名・モバイル受付画面の戻りリンク文言を更新
- 受け入れ条件「QR受付画面から一覧・管理の責務が切り離されている」を満たす

### 各 PR 共通の確認
- `npm run typecheck` / `npm run lint` / `npm test`
- `npm run dev`（モックモード）で次を実際に操作して確認：
  - 予約管理から明日以降の予約の「問診確認」を開ける
  - 要対応の問診で本人確認 → 確認済になり、一覧の状態も変わる
  - 付け替え、スタッフ確認メモの保存
  - QR受付で読取 → 要約 → 詳細へ移動 → 戻る → 名簿へ追加
  - `questionnaires.read` だけの役職で一覧と詳細が見られ、操作ボタンは出ない
  - ログアウト状態で `/questionnaires` を開くとログインへ移動し、ログイン後に戻ってくる

---

## 6. UI 刷新ブランチ（PR #127）との関係

| 進め方 | 良い点 | 注意点 |
|---|---|---|
| **A. 先に #127 を main に取り込み、その上で #126 を作る（推奨）** | Issue の要望どおり shadcn/ui・AppShell・AlertDialog・Sonner で作れる。スキャン画面を二度書き換えずに済む | #127 は main より 27 コミット古く、#107（付け替え）のスキャン画面の変更とぶつかる。取り込み時にこの解消が必要 |
| B. main の現行 UI（素の Tailwind）で #126 を作り、あとで #127 を当てる | すぐ着手できる | #127 側のスキャン画面の書き換え（+906行）と全面的にぶつかり、新しい画面も後で作り直しになる |
| C. #127 から必要な部品（`src/components/ui/*`・`AppShell`）だけ先に取り込む | スキャン画面の衝突を避けつつ新デザインで作れる | #127 との二重管理になる。#127 本体は別途整理が必要 |

---

## 7. この Issue では扱わないもの（後続の候補）

- 医師許可書の有効期限管理（顧客台帳側。DAN の目安では約1年）
- 一覧の CSV 出力・印刷
- 問診の状態確認 API が他の参加者の情報を返す件（#111）、QR 利用不可時の受付手順（#125）は別 Issue のまま

---

## 参考にした情報源

- [Smartwaiver: Waiver Console での参加者検索](https://support.smartwaiver.com/hc/en-us/articles/360056590592-How-do-I-search-for-a-participant-in-the-Waiver-Console-)
- [Smartwaiver: フラグ付き回答の表示](https://support.smartwaiver.com/hc/en-us/articles/360056591272)
- [Smartwaiver: Waiver Console](https://www.smartwaiver.com/blog/waiver-console)
- [Smartwaiver: Waiver Kiosk](https://www.smartwaiver.com/waiver-kiosk)
- [DiversDesk: ファンダイバーのデジタル受付](https://diversdesk.vercel.app/blog/en/blog1-how-to-digitally-onboard-fun-divers/)
- [Lueira: Dive center management software](https://lueira.com/en/dive-center-management-software/)
- [Divery: Self check-in for customers](https://divery.zohodesk.eu/portal/en/kb/articles/self-check-in-for-customers)
- [RaftLabs: Scuba Dive Center Management Software](https://www.raftlabs.com/services/scuba-dive-center-management)
- [Singenuity: 施設向け同意書管理ガイド](https://singenuity.com/blog/attraction-waiver-management-guide)
- [OMUSUBI 料金](https://jcation.com/omusubi/pricing/) / [JAMマリンクラブ導入事例](https://jcation.com/omusubi/?p=9213)
- [UHMS: Diver Medical Participant Questionnaire (2026)](https://mail.uhms.org/images/Recreational-Diving-Medical-Screening-System/forms/Diver_Medical_Participant_Questionnaire_10346_EN_English_2026-01-01.pdf)
- [DAN: Health Status](https://dan.org/safety-prevention/return-to-diving-safely/health-status/)
