# LayCAT TODO

将来対応候補の機能・改善アイデアを記録するファイル。
確定した実装計画・仕様は別途 `docs/` 配下にドキュメント化する。

---

## タブグループ作成機能（優先度：中）

### 概要
ショットタブで既存の複数選択機能（`state.shotSel`）で選択したショット群を、まとめてタブグループとして開く。

### ユースケース
- レビュー時に「今日チェックする 10 カット」を選んでタブグループ化 → 1 グループで並列作業
- チーム内で「あるシーンの全カット」をまとめて開いて連携チェック

### スコープ検討時の論点（2026-09-02 時点）

**1. データモデル**
- A. `state.tabGroups = [{id, name, taskIds:[], color}]` を localStorage 保持（個人設定）
- B. laycat.project.json に保存（チーム共有）

**2. 見た目**
- A. インライン下線＋左端に小ラベル（実装最小・約 200 行）
- B. 折りたたみヘッダ `▼ グループ名 (3)`（実装中規模）
- C. セパレーター区切り（実装最小）

**3. UX**
- 選択→作成：ショット選択バーに「＋ タブグループ作成」ボタン
- 既存タブをグループに追加：右クリック→「グループに追加」メニュー（初版はスコープ外）
- タブの ✕ でグループから自動除去、空になったら自動削除

**4. アクション**
- 必須：作成・全メンバー閉じる
- オプション：名前変更・色変更・グループごと削除（タブは残す）

### MVP 提案（未着手）

- 1: A（localStorage・個人設定）
- 2: A（インライン下線＋ラベル）
- 3: 選択→作成のみ
- 4: 作成 ＋ 全メンバー閉じる ＋ 名前変更 ＋ グループごと削除

見積り：**約 200 行**（既存の task-tabs 描画・D&D と競合しない形で組み込む）。

### 参考実装位置
- 選択バー UI：[laycat_dev.html:5173-5186](../laycat_dev.html) 付近（`▶ 選択した動画を REEL に追加` の隣に追加）
- タブ描画：[laycat_dev.html:4489-4695](../laycat_dev.html) 付近（`state.openTasks` ループ内でグループ判定・ラベル差込）
- 状態：`state.openTasks` に並列で `state.tabGroups` を追加

---

## ユーザー基盤・環境設定・役職システム（優先度：高）

### 概要
Firestore に `laycatUsers/{emailKey}` コレクションを新設し、各 LayCAT ユーザーのプロフィール・環境設定・役職を格納。端末間で同期される。

### 動機
- 現状：ユーザー設定は localStorage のみ → ブラウザ変更で消える／端末間で同期不可
- 現状：役職の概念がない（`projectMembers.roles` は per-project の割当のみ）
- 現状：既存 `laynaAccess/loggedUsers` は単一ドキュメントに全ユーザー map で入っているため詳細設定に不向き

### データモデル案
```
laycatUsers/{emailKey}
├── email, displayName, photoURL, createdAt, lastSeen
│
├── profile: {
│     roles: ["animator","director"],  // 複数選択可
│     primaryRole: "animator",         // メインバッジ用
│     skills: ["3DCG","VFX"],          // 詳細スキル（任意）
│     company: "○○スタジオ",
│     bio: "..."
│   }
│
└── preferences: {
      shortcuts: { newTab: "Ctrl+T", ... },
      upload: { notifyDefault: true, ... },
      annotation: { defaultColor: "#ff5c5c", brushW: 3 },
      ui: { fontSize: 14 },
      reel: { autoPlay: true }
    }
```

### 事前定義役職（`ROLE_TYPES`）
`director` / `producer` / `pm` / `layouter` / `animator` / `modeler` / `rigger` / `compositor` / `paint` / `bg` / `vfx` / `cg` / `reviewer` / `client` / `other`
各役職に：表示名（日本語）・アイコン・色。

### Firestore ルール
```
match /laycatUsers/{emailKey} {
  allow read: if signedIn();  // 他人の displayName/role 閲覧（メンション UI 用）
  allow write: if signedIn()
    && request.auth.token.email.lower().replace('[.@#$/]', '_') == emailKey;
}
```

### 段階実装プラン
- **Phase 1（1 日）**：`laycatUsers/{emailKey}` 基盤・ログイン時 upsert・Firestore ルール
- **Phase 2（半日〜1 日）**：環境設定モーダル（プロフィールタブ＋役職選択）
- **Phase 3（半日）**：役職バッジをタブ・コメント欄・メンションで表示
- **Phase 4（半日）**：プロジェクトメンバー追加時に LayCAT ユーザー DB から選択
- **Phase 5（1〜2 日）**：@メンション の職種フィルタ・統計反映

見積り：MVP（Phase 1 + 2）で **2 日**、フル実装で **4〜5 日**。

### 既存機能への影響
- `laynaAccess/loggedUsers` は併存（アクセスコンソールの表示互換のため）
- `projectMembers.roles` は per-project 割当として残す（グローバル役職とは別レイヤー）
- `projectMembers` に「LayCAT 登録済みユーザーから追加」導線追加（既存の手動入力も併用可）

### 応用先の TODO 候補（別項目化予定）
- **ローカル運用の監査ログ**：役職＋ユーザー DB を前提に「誰が何をしたか」記録
- **稼働期間集計**：各ショットの状態遷移＋担当者を集計してグラフ化・工数計算

---

## ローカル運用（フォルダ運用）の監査ログ（優先度：中）

### 概要
現状 R2 運用は Worker 経由で Firestore `laynaAudit` に監査ログを残しているが、フォルダ運用は Worker を経由しないため一切ログが残らない。プロジェクトフォルダに append-only の JSONL ログを保存し、誰がいつ何をしたか（アップロード・ステータス変更・提出・メンバー追加等）を後追い可能にする。

### 動機
- フォルダ運用は運営者に見えない代わりに、**内部監査もできない**という盲点あり
- チーム内で「誰がこの版を上げた？」を追いたい時に手掛かりがない
- 稼働期間集計の生データにもなる

### データモデル案
```
projects/{pid}/_audit/
  ├── 2026-09.jsonl        // 月別 JSONL（append-only・1 行 1 イベント）
  ├── 2026-10.jsonl
  └── ...
```

各行の形式（JSON Lines）：
```json
{"ts":"2026-09-08T14:23:45.123Z","actor":"tanaka@studio.jp","actorName":"田中太郎","kind":"upload","nodeId":"nd_xxx","versionId":"ver_yyy","meta":{"filename":"cut010_v3.mp4","size":52428800}}
{"ts":"2026-09-08T14:25:12.456Z","actor":"yamada@studio.jp","actorName":"山田花子","kind":"status_change","nodeId":"nd_xxx","meta":{"from":"pending","to":"approved"}}
```

### 記録対象イベント
- **`upload`** …版アップロード（動画・EXR）
- **`status_change`** …ステータス変更
- **`assignee_change`** / **`reviewer_change`** …担当・チェック担当変更
- **`submit`** …提出
- **`review_note`** …アノテ送信
- **`comment`** …コメント追加
- **`node_add`** / **`node_delete`** …ショット・工程の追加削除
- **`member_add`** / **`member_remove`** …プロジェクトメンバー変更
- **`login`** …LayCAT でこのプロジェクトを開いた（起動時に 1 回だけ）

### 各イベントに含むフィールド
- `ts`：ISO タイムスタンプ
- `actor`：認証メール（＝ユーザー ID）
- `actorName`：表示名（snapshot・後から変わっても記録は残る）
- `actorRole`：主役職（laycatUsers から snapshot）
- `kind`：イベント種別
- `nodeId` / `versionId` / `submitId`：対象 ID
- `meta`：kind ごとの詳細情報

### 書き込みフロー
- 各アクション実行後、`storage.appendAudit(pid, event)` を呼ぶ
- 実装：現在月の `_audit/YYYY-MM.jsonl` に 1 行追記
- ファイル書き込み失敗時は console.warn（アプリ動作は継続）
- 月替わり時は自動でファイル分割

### 閲覧 UI
- プロジェクト設定に「📜 監査ログ」タブ
- フィルタ：日付・ユーザー・イベント種別
- CSV エクスポート

### 実装コスト
- **Phase 1**：`storage.appendAudit()` 実装・upload/status_change だけ記録：**半日**
- **Phase 2**：全イベント種別記録：**1 日**
- **Phase 3**：閲覧 UI：**1〜2 日**
- 合計 **2〜3 日**

### R2 運用との整合
- R2 は既存 `laynaAudit` に集約（変更なし）
- フォルダ運用のみ `_audit/` を有効化（設定でオフ可能）
- 両方で使う場合は各自に記録される（要用途整理）

### 課題
- **改ざん可能**：ローカルファイル書き込みなので誰でも編集可能（悪意ある改ざんは検知できない）
- **削除された shot に紐付いた log**：node 削除後もログ側に残る（監査目的なのでこれで OK）
- **ファイルサイズ**：大規模プロジェクトで数 MB になる可能性 → 月別分割で緩和
- **同期タイミング**：Google Drive 経由だと反映まで数十秒ずれることあり

---

## 進行管理ボード「pmboard」（スケジュール＋工数＋監査ログ 統合外部 HTML・優先度：高）

### 概要
LayCAT 本体からアクセス可能な**外部 HTML（`pmboard.html`）** として実装。**スケジュール・工数集計・監査ログを 1 つのツールに統合**した進行管理ボード。「機能分散を避ける」方針から、当初計画していた `manhours.html` を廃案にして本ツールに吸収。会社方針「目標 → 取り組み → 照合」の "照合" フェーズを支えるツール。

UI モックアップ（HTML）：[pmboard.html](../pmboard.html) — 実装ロジックなし・見た目確認用。

### 動機
- **スタジオ経営**：各カットの実所要時間を把握して見積もり精度を上げる
- **進行管理**：予定 vs 実績で遅延ショットを早期検出
- **個人管理**：自分の作業ペース・工数傾向を自己分析（会社方針「照合」）
- **プロジェクト振り返り**：進行がどうだったかを可視化して次回改善に活かす

### 外部 HTML の構造（`pmboard.html`）
`access-console.html` と同じパターンで独立 HTML。LayCAT 本体の「メニュー → 進行管理」から新規タブで起動。データアクセスは **ユーザーがプロジェクトフォルダを FSA API で選択**（access-console 方式）。初回選択後は IndexedDB に永続化。

**却下案**：`postMessage` 経由（window 参照必要・実装複雑）／共通 IndexedDB（同一オリジン限定・二重管理）。

### UI 構成（5 タブ・スケジュールがプライマリ）

| タブ | 内容 | データ源 |
|---|---|---|
| 📅 **スケジュール**（メイン） | ショット別・予定 vs 実績のガントチャート | schedule.json + status.json.history |
| ⏱ **工数** | 稼働期間の集計・案 A / B 併記 | status.json.history |
| 🔁 **リテイク** | ショット別リテイク数の折れ線 | status.json.history |
| 📈 **アクティビティ** | 日別アップ/操作数の折れ線 | version.uploadedAt + audit log |
| 📜 **操作ログ** | 生ログの検索・フィルタ・CSV | audit log |

### スケジュール機能の設計判断（合意済み）

- **予定データの保存先**：`schedule/{sid}.json`（per-shot ファイル・status.json と同パターン）
- **予定の粒度**：工程（ステージ）単位（layout / anim / comp 等ごとに start/end）
- **予定入力の権限**：既存の projectMembers 権限モデル踏襲（将来 laycatUsers 完成後に絞り込み可）
- **予定編集 UI の場所**：外部 HTML 側で完結（ドラッグでバー伸縮）
- **タイムスケール**：週表示デフォルト＋日/月切替＋ホイールでズーム
- **予定 vs 実績の表示**：同一行に重ね表示（予定＝半透明破線枠、実績＝実線塗り）
- **リソースビュー**（担当者別ガント）：Phase 2
- **マイルストーン・依存関係**：Phase 1 は start/end のみ、Phase 3 で依存線
- **未計画ショットの扱い**：グレー枠で「未計画」ラベル表示（PM の気づきになるため）
- **カレンダー・営業日設定**：Phase 2 で追加
- **UI 一貫性**：LayCAT 本体の色（`--purple` `--cyan`）・フォント（Space Grotesk / Noto Sans JP）・操作パターンを継承

### `schedule/{sid}.json` スキーマ
```json
{
  "v": 1,
  "shotId": "nd_xxx",
  "plannedStart": "2026-10-01",
  "plannedEnd": "2026-10-15",
  "stages": [
    {"stageId": "layout", "plannedStart": "2026-10-01", "plannedEnd": "2026-10-03"},
    {"stageId": "anim",   "plannedStart": "2026-10-04", "plannedEnd": "2026-10-10"},
    {"stageId": "comp",   "plannedStart": "2026-10-11", "plannedEnd": "2026-10-15"}
  ],
  "milestones": [{"ts": "2026-10-08", "label": "中間チェック"}],
  "notes": "",
  "updatedAt": "2026-09-14T12:00:00Z",
  "updatedBy": "pm@studio.jp",
  "_rev": 3
}
```

### 稼働期間の算出方法（合意：C・両方併記）

**A. 作業中限定**：`作業中` 突入 → `作業中` 離脱 の時間の合計（正確だが status 更新徹底が必須）

**B. 未着手離脱〜次工程移行**：`未着手` 以外に遷移 → 次工程移行 or `クライアントOK` までの総計（停止時間を含むが取りこぼしにくい）

**C. A + B 併記（採用）**：両方を計算し、UI で切替表示。判断材料として最強で、現場で運用しながら判断できる。

### 工程完了の自動判定
LayCAT のショットは工程（layout / anim / comp 等）ごとに子ノード（`type:review`）を持ち、子ノード単位で status を持つ。**次工程の status が動いた時点で前工程は自動的に "完了" 扱い**にすれば、既存 UI 変更なしで成立。「工程完了」ボタンは不要。

### リテイク数集計
`status.json.history` から派生：
- **クライアントリテイク**：`クライアントOK` → 何か → 再度作業系 に遷移した回数
- **社内リテイク**：`チェック待ち` → `差し戻し` に遷移した回数
- **完了回数**：`クライアントOK` に到達した回数

**status の意味づけ（合意：a・設定 UI）**：プロジェクト設定で「クライアントOK に該当する status」「差し戻しに該当する status」を明示指定する UI を追加。プロジェクトごとに status ID がカスタム可能なので必須。

### 同一作業者 × 同日 × 複数ショットの割り振り

**ルール**：1 日 ÷ その日に作業したカット数（作業者本人の稼働は等分配される）

**「作業した」判定の基準（合意：1b）**：その日に何らかの操作をした日（status 変更・アップロード・コメント）。案 A / B のどちらでも整合し、他プロジェクトの余暇日を除外できる。

### 集計軸
- ショット別
- 工程別（レイアウト／作画／仕上げ 等）
- 担当者別
- 期間別（週次・月次）
- 職種別（アニメーター全体／モデラー全体）

### データソース

| ソース | 現状 | 用途 |
|---|---|---|
| `status/{sid}.json.history` | ✅ 実装済（v:5） | 稼働期間・リテイク集計の主データ |
| `shots/{sid}.json.versions[].uploadedAt` | ✅ 実装済 | 版アップロード履歴・アクティビティ |
| 監査ログ（audit/*.jsonl） | ⚠ 別 TODO | 操作ログ・アップ以外の日別アクティビティ拡張 |
| `laycatUsers/{emailKey}` | ⚠ 別 TODO | ユーザー別集計・役職別集計 |

**Phase 1 の材料は既に揃っている**（v:5 status.json + version）。監査ログ・ユーザー基盤は Phase 2 で拡張。

### 合意済み設計判断（2026-09-14）
すべて推奨案で合意済み。

- **稼働期間の算出方法**：C（案 A・作業中限定 と 案 B・未着手離脱〜次工程 を併記・UI で切替）
- **status の意味づけ設定**：a（プロジェクト設定 UI で「クライアントOK に該当する status」「差し戻しに該当する status」を明示指定）
- **Phase 1 スコープ**：スケジュール + 工数 + リテイク + アクティビティ（アップロードのみ）まで
- **同一作業者 × 同日の割り振り**：Phase 2 で実装（Phase 1 は単純な総計）
- **監査ログ TODO との統合**：Phase 2 で同時実装（audit/YYYY-MM.jsonl 形式を pmboard 要件も踏まえて設計）
- **アクティビティ判定基準**：その日に何らかの操作をした日（1b）
- **予定編集 UI**：外部 HTML 側で完結（ドラッグで伸縮）
- **UI 命名**：`pmboard.html`（PM Board = Production Management Board）

### 実装フェーズ

**Phase 1（pmboard MVP・監査ログ不要・9〜11 日）**
1. `pmboard.html` スケルトン + FSA API でプロジェクトフォルダ選択（0.5 日）※ UI モック済
2. データ読み込みエンジン（status.json / shots/*.json / schedule/*.json / laycat.project.json）（0.5 日）
3. status の意味づけ設定 UI（クライアントOK・差し戻し等の対応付け）（0.5 日）
4. **スケジュールタブ**：予定 vs 実績ガント SVG（2 日）
5. **予定編集 UI**：ドラッグでバー伸縮・工程ごとの区切り（1.5 日）
6. **工数タブ**：案 A / B 併記の稼働時間バー（1 日）
7. **リテイクタブ**：折れ線 SVG（0.5 日）
8. **アクティビティタブ**：アップロード日別折れ線（0.5 日）
9. LayCAT 本体にメニュー導線追加（0.25 日）
10. 動作検証・多人数運用テスト（1 日）

**Phase 2（監査ログ統合・拡張・4〜5 日）**
1. 監査ログ TODO を並行実装（audit/YYYY-MM.jsonl append-only ロガー）
2. アクティビティ折れ線に全操作を追加
3. 操作ログタブ（フィルタ・CSV エクスポート）
4. 同一作業者 × 同日の 1 日÷カット数 割り振り実装
5. laycatUsers/ 連携（ユーザー別・役職別集計・リソースビュー）
6. カレンダー・営業日設定（休日除外オプション）

**Phase 3（拡張・任意）**
- 依存関係線（工程 A 終了 → 工程 B 開始）
- マイルストーンピン
- 遅延アラート通知
- クリティカルパス自動算出

**合計 Phase 1 + 2 で 13〜16 日**。統合により単独実装（工数のみ 7〜9 日＋スケジュール別実装 6〜8 日）より 2〜3 日短縮。

### 依存関係マップ
```
ステータス JSON 分離（v:5・実装済） ✅
    │  history[] が主データ源
    ▼
pmboard Phase 1 ◀────────── ステータス意味づけ設定 UI
（スケジュール + 工数 + リテイク +
   アクティビティ タブ）
    │
    │ schedule/{sid}.json を新規追加
    │ （同じ v:5 パターン）
    │
    ├─────────────────────────┐
    ▼                          ▼
監査ログ TODO ◀── Phase 2 統合 ── ユーザー基盤 TODO
    │  (audit/YYYY-MM.jsonl)         │  (laycatUsers/{emailKey})
    └─────────────┬────────────────┘
                  ▼
          pmboard Phase 2（操作ログタブ・リソースビュー）
                  │
                  ▼
          pmboard Phase 3（依存線・マイルストーン・アラート）
```

### 課題・論点
- **稼働 ≠ 実労働時間**：案 A でも「作業中」放置は含まれる。「概算」割り切りが前提。
- **休日判定**：土日祝日を除外する仕組みが必要（オプションでカレンダー設定）
- **想定精度**：あくまで概算。労務時間管理システム（給与計算等）の代替にはならない
- **プライバシー**：個人稼働時間の集計は同意 UI が必要かも（laycatUsers の preferences に「集計対象に含める」フラグ）
- **status のカスタム定義**：プロジェクトごとに status ID が異なるため、意味づけ設定 UI（Q2-a）が実質必須

### 課題・要検討
- **status のカスタム定義**：プロジェクトごとに status ID が異なるため、意味づけ設定 UI が実質必須（クライアントOK / 差し戻し等の対応付け）
- **同一作業者 × 同日**：Phase 2 で 1 日÷カット数 の割り振り実装（判定基準：その日に何らかの操作をした日）
- **予定編集の権限**：Phase 1 は既存 projectMembers 権限モデル、Phase 2 で laycatUsers 役職連動
- **予定と工程テンプレートの同期**：新規ショット追加時に工程テンプレから予定を自動生成する仕組み

### 着手条件
以下がすべて満たされたタイミングで実装着手：
1. 会社側の実運用準備が整い、進行管理データを実業務で使う意思がある
2. UI モックアップ（pmboard.html）で見た目の合意が取れている
3. 監査ログ TODO と同時実装で進める合意がある（Phase 2）
4. 実装スケジュール（Phase 1 で 9〜11 日）が業務に確保できる

---

## ステータス JSON 分離（v:5 化）— 巻き戻り事故の根本解決（優先度：高）

### 概要
`shots/{sid}.json` に混在している `status`（および任意で `assignee`/`reviewer`）を、`status/{sid}.json` という別ファイルに物理的に分離する。3-way マージ経路から `status` を **原理的に外す** ことで、巻き戻り事故の再発余地を絶つ。

### 動機
- **巻き戻り事故の恒久解決**：v.027／v.039／v.045→v.048 と、3-way マージ調整のたびに新変種が出続けている歴史がある。「マージが status を触れる限り、抜け穴を塞ぐ戦いは終わらない」ため、マージ経路から物理的に外す。
- **監査ログ・工数集計と設計が完全一致**：3 機能が 1 つの土台に乗せられる（下記「依存関係」参照）。
- **コード保守性の向上**：`_mergeNode3` から status ブロック（16 行）＋関連 200〜300 行のマージロジックが削除可能。v.048 の 3 段防御コードも撤去できる。

### なぜファイル分離か（代替案との比較）

過去に検討した 2 案との比較：

| 案 | 事故排除の強度 | 実装コスト | 監査ログとの親和性 | 汎用性 |
|---|---|---|---|---|
| narrow-writer（書き込み経路を絞る） | ⚠ コードミスに弱い | ~2.5 日 | ○ | ○ |
| updatedAt 比較（値ごとにタイムスタンプ） | ⚠ 時計ズレに依存 | ~3〜4 日 | ○ | ✅ |
| **ファイル分離（本案）** | ✅ 物理的に無理 | ~4〜5 日 | ✅✅ | ○ |

**結論**：多少コスト高でもファイル分離が最強かつ副産物（監査ログ・工数集計との統合）が大きい。

### ストレージ構造変更

**現状 v:4**
```
projects/{pid}/laycat.project.json     ← 骨格 nodes + shotIds
projects/{pid}/shots/{sid}.json        ← shot ノード + kids + status 全部
projects/{pid}/submits/{sid}.json
```

**提案 v:5**
```
projects/{pid}/laycat.project.json     ← 変更なし
projects/{pid}/shots/{sid}.json        ← status キーを除去（それ以外は現状通り）
projects/{pid}/status/{sid}.json       ← ★NEW｜status + updatedAt + updatedBy + history
projects/{pid}/submits/{sid}.json      ← 変更なし
```

### `status/{sid}.json` のスキーマ
```json
{
  "v": 1,
  "shotId": "nd_xxx",
  "status": "pending",
  "updatedAt": "2026-09-11T14:23:45Z",
  "updatedBy": "tanaka@studio.jp",
  "source": "ui",
  "history": [
    {"ts":"2026-09-10T09:00:00Z","by":"tanaka@studio.jp","from":null,"to":"in_progress","source":"ui"},
    {"ts":"2026-09-11T14:23:45Z","by":"tanaka@studio.jp","from":"in_progress","to":"pending","source":"upload"}
  ],
  "_rev": 5
}
```

`source` は `"ui"` / `"upload"` / `"submit"` / `"migrate"` のいずれか。マージ経路や自動整合ロジックからの書き込みは物理的に発生させない（＝存在しない）。

### 事故が発生し得ない理由
- **shot3 の工程変更 → `shots/{s3}.json` のみ書き換え**。`status/{s1}.json`, `status/{s2}.json` は物理的に触らない → shot1/2 の status が変わる余地が存在しない。
- **3-way マージから status が完全に外れる**：`_mergeNode3` の status ブロックは削除。
- **baseline 乖離が status に影響しない**：shot ファイルの baseline がズレて false-dirty 判定に落ちても、書き込まれるのは shots/{sid}.json だけで、そこには status が入っていない。

### 実装フェーズ

| Phase | 内容 | 見積 |
|---|---|---|
| 1 | v:5 スキーマ定義・status/{sid}.json 形式決定 | 0.5 日 |
| 2 | storage 層に `loadStatus/saveStatus/loadAllStatuses/delStatus` 追加（フォルダ運用） | 0.5 日 |
| 3 | R2 Worker に status オブジェクトの CRUD 追加＋クライアント側の同 API | 1 日 |
| 4 | 起動時ロード：`loadProject` で shot と status を並行取得 → `node.status` に注入 | 0.5 日 |
| 5 | 保存フロー：status 変更は `saveStatus()` 経由に集約、`saveProjectSplit` からは status 除外 | 0.5 日 |
| 6 | v:4 → v:5 migrate：起動時に既存 shot.status を status/{sid}.json へ書き出し（1 回だけ） | 0.5 日 |
| 7 | `_mergeNode3` から status を除去、v.048 の 3 段防御コード撤去 | 0.25 日 |
| 8 | 動作検証・多人数運用テスト | 0.5 日 |

**合計 ~4.25 日**（監査ログ・工数集計と統合実装すればさらに短縮可能）

### 依存関係マップ

```
ユーザー基盤（laycatUsers/{emailKey}）
    │  updatedBy に使うため
    ▼
ステータス JSON 分離 ◀────┐
    │                      │  history 配列が生データ
    │ 変更履歴を提供         │
    ▼                      │
監査ログ ─────────────────┘（相互参照）
    │
    │ 集計対象データ
    ▼
稼働期間・工数集計
```

**推奨着手順序**：
1. ユーザー基盤（Phase 1〜2） → `updatedBy` の基盤
2. ステータス JSON 分離（Phase 1〜7） → 巻き戻り根絶＋履歴データ源
3. 監査ログ（他イベントの記録） → status 以外のイベントも記録
4. 稼働期間・工数集計 → 上記データを集計

### 課題・論点
- **v:4 → v:5 マイグレーション**：起動時に 1 回だけ shot.status を抜き出して status/{sid}.json を作成。冪等性を担保（既に status ファイルがあれば skip）。
- **後方互換**：旧 laycat.html（v:4 のみ理解）で開くと status が消えて見える。**Beta を先に v:5 対応してから広く公開**する順序が必要。
- **R2 Worker 拡張**：既存の shots/submits と同パターンで API 追加。認可は同じ owner/members ベース。
- **ファイル数増加**：ショット数 × 1 ファイル増える（100 ショット → 100 ファイル）。フォルダ運用では気にならない。R2 では 1 プロジェクト数千オブジェクトになる可能性 → list 系 API に注意。
- **assignee/reviewer も同様に分離するか**：初版は status のみ、必要に応じて後続で `assignee/{sid}.json` を追加（本案の設計を踏襲）。

### v.048（現状の 3 段防御）との関係
- 現在の 3 段防御（`_shotFileJsonForBaseline` ヘルパ／rev 逆行ガード ×2）は **暫定対策**。
- 本 TODO 実装時に **Phase 7 で全撤去**し、コードを大幅に簡素化できる。
- それまでは 3 段防御で当面回す（ユーザー報告の再現路は塞げているため実用上問題なし）。

### 実装トリガー
- 会社側の実運用準備が整い、監査ログ・工数集計の設計フェーズに入るタイミングで着手。
- 単独で着手する優先度は現時点では低いが、他 3 機能と統合すれば実装コスト対効果が最大化する。

---

## 稼働期間集計：時間帯マスク＋証跡ベースの残業拡張（優先度：高／PMB 連動）

### 概要
PMBoard の「工数タブ」で使う稼働期間集計の精度を上げるため、単純な「ステータス滞在時間の合計」ではなく、**時間帯マスク＋監査ログイベントによる窓伸縮**で「実稼働時間帯だけ」を切り出して合計する方式を導入する。

### 背景・動機（2026-09-29 議論メモ）

**選択肢の比較**
1. **マウスアイドル検知（不採用）**
   - ブラウザ内でしか活動を見られない → Maya/Blender/AE 等の外部アプリで作業しているアニメーターは「稼働ゼロ」判定される
   - プライバシー・監視色が強く、現場心証が悪い
   - LayCAT を常時アクティブに触る役職（PM／演出）にしか使えない副次的シグナル
2. **時間帯マスク（採用ベース）**
   - 深夜・休憩・土日祝など「確実に非稼働」な帯を機械的に除外
   - クライアント計測不要・決定論的・改ざん耐性◎
3. **監査ログイベントによる窓伸縮（採用）**
   - 除外帯にも実イベント（アップロード／ステータス変更／アノテ送信 等）があれば、その時刻を根拠に稼働窓を前後に拡張
   - マウス検知と違い「意図的行動」ベースなので偽陽性ほぼゼロ

### 集計アルゴリズム草案

**日単位ループ：**
1. `coreHours = {start: '10:30', end: '19:30'}` をベース窓とする（プロジェクト／ユーザーで上書き可）
2. その日の監査ログから、当該ショットに紐づく **稼働扱いステータス** 中のイベントを抽出
3. 定時前の最早イベント時刻 `T_early` があれば、窓開始を `min(coreHours.start, T_early)` に前倒し
4. 定時後の最遅イベント時刻 `T_late` があれば、窓終了を `max(coreHours.end, T_late)` に後倒し
5. `[窓開始, 窓終了]` とショットのステータス滞在ウィンドウとの積集合を取って加算

**重要な制約：**
- **稼働扱いステータス限定**でカウント（`オミット` `完了` `チェック待ち` 等の非稼働ステータスは除外）
  - 夜中に「オミット」タグを 1 回打っただけで残業計上される誤検出を防ぐ
- **日境界は 04:00**（アニメ現場慣習に近い）：0:30 のアップロードは前日残業として集計
- **拡張の上限キャップ**：1 日 20 時間を超えたら要調査フラグ（異常値検出）
- **土日祝**：ベース窓なし。イベントがあった時のみ「最早イベント〜最遅イベント」を窓とする

### coreHours の階層設定

**3 レイヤーで柔軟性を確保：**
1. **プロジェクト単位デフォルト**：`laycat.project.json` → `manhours.coreHours = {start: '10:30', end: '19:30'}`
2. **ユーザー単位上書き**：Firestore の `laycatUsers/{emailKey}` に `coreHours: {start: '17:00', end: '02:00'}`（シフト勤／フレックス勤）
3. **モード選択**：`manhours.mode = 'coreHours' | 'evidenceOnly'`
   - `evidenceOnly` モードはベース窓なし。その日の最早イベント〜最遅イベントだけを稼働窓とする（LayCAT を必ず触るタイプの人向け／フリーランス／深夜勤）

### 想定 config 例

```jsonc
// laycat.project.json
{
  "manhours": {
    "mode": "coreHours",
    "coreHours": { "start": "10:30", "end": "19:30" },
    "dayBoundaryHour": 4,
    "workingStatuses": ["作業中", "1次チェック", "リテイク", "監修リテイク"],
    "excludeWeekend": true,
    "holidayCountry": "JP",
    "maxDailyWindowHours": 20
  }
}

// Firestore: laycatUsers/{emailKey}
{
  "coreHours": { "start": "17:00", "end": "02:00" },  // シフト勤の個人上書き
  "manhoursMode": "evidenceOnly"                       // または モード自体を上書き
}
```

### 副産物として拾える KPI

- **窓拡張時間の週次／月次合計**＝実質残業時間の近似
- **深夜帯（22:00 以降）にイベントがあった日数**＝過重労働フラグ
- **定時内で収まった日 vs 拡張日の比率**＝残業頻度指標
- **ショット別「深夜稼働イベント数」**＝どのショットで揉めているかの可視化

### 割り切り（内部説明用テンプレ）

> LayCAT の稼働集計は「進行トレンド」と「LayCAT 上での活動記録」を出すツールで、労務時間の正確な把握・給与計算のための時間管理は別システム（勤怠 SaaS 等）で行う。両者を併用することで「進行の可視化」と「労務管理」を両立させる。

### 実装フェーズ案

- **Phase 1**：`laycat.project.json` に `manhours` ブロック追加、時間帯マスクのみ実装（ユーザー上書き無し）
- **Phase 2**：監査ログイベントによる窓拡張ロジック追加
- **Phase 3**：`laycatUsers/{emailKey}` の `coreHours` 上書き対応
- **Phase 4**：`evidenceOnly` モード対応
- **Phase 5**：自動シフト検出（過去 30 日のイベントヒストグラムからサジェスト）
- **Phase 6**：PMBoard 工数タブの表示更新（拡張分を色分け・残業帯を強調）

### 実装トリガー
- ユーザー基盤・監査ログ機能（[TODO 内既存項目](#ユーザー基盤環境設定役職システム優先度高)）が着地し、Firestore に個人プロフィールが持てるようになったタイミング。
- Phase 1（プロジェクト単位マスクのみ）は Firestore 依存が無いので、監査ログの整備と同時に先行実装可能。

---

## 完了ステータス（OK）の判定ロジック刷新（優先度：中／PMB 連動）

### 背景（2026-10-03）

現状の `isDoneStatus`（LayCAT）／`isStatusDone`（pmboard）はラベルを正規表現で判定：

```js
if(statusId === 'approved' || statusId === 'omit') return true;
return /完了|承認|上がり|フィックス|オミット|ok\b|omit|done|fix|approve|complete/i.test(label);
```

将来「山田OK」「田中OK」「クライアントOK」のように**チェック担当者ごとに OK ステータス**を用意する運用が入ると、
現ロジックでは最初の「山田OK」の時点で以下が誤発火する：

- pmboard 工数集計：work セグメントが閉じる → 以降の作業時間が加算されない
- pmboard スケジュール：実績バーが終端する → ガントが実態より早く終了
- LayCAT 進捗集計：完了扱いになり「残り工数」から外れる

### 設計案

ステータス側に明示フラグを追加（`checkWait:true` / `clientWait:true` と同じパターン）：

- **`done:true`** … このステータスは完了扱い（工数集計・ガント実績の終端）
- 中間承認（山田OK・田中OK）は `done:false` の work ステータスとして残す

### 変更箇所

1. **LayCAT ステータス設定モーダル**：
   - `checkWait` チェックボックスの横に「☑ 完了扱い（工数・進捗の終端）」追加
   - 保存：`projStatuses[].done = true/false`
2. **判定ロジック（LayCAT + pmboard）**：
   - `statusId === 'approved' || 'omit'` → 既定で done 相当（既存挙動温存）
   - 他は `s.done === true` のみ true
   - 後方互換：`done` フラグ未設定の既存プロジェクトは **正規表現フォールバック** を残す（挙動変化なし）
3. **UI 補助**：
   - ステータスプルダウンに「完了」バッジを添えて作業者が誤認しないように
   - ステータス設定モーダルで「OK を含むラベルを作ったとき」に **完了扱いにしますか？** の確認ダイアログ（regex 誤爆防止）

### 判断待ちの論点

- regex フォールバックを残すか切るか（残す＝既存安全／切る＝設計クリーン、推奨は残す）
- 中間承認（山田OK）を表示的に特別扱いするか（バッジ色・順序）、工数判定のみ変えるか
- 「クライアントOK」を既定で `done:true` にする UI 支援を入れるか

### 影響範囲

- `laycat_dev.html`：`isDoneStatus`・ステータス設定モーダル
- `pmboard_dev.html`：`isStatusDone`・（間接的に `isWorkStatus` / `isStatusCheckWait`）
- 書き込みは `projStatuses` の 1 フィールド増やすだけ（ショット・work・version 側は無変更）

---

## 資料タブ：実データ対応（プロジェクトフォルダ内に専用 JSON 格納）（優先度：中／編集機能プラン化とセットで着手）

### 背景（2026-10-06）

LayCAT 本体 v.086〜v.089 と pmboard v.042〜v.045 で資料タブ（PureRef 風 無限キャンバス）を UI のみ実装。
現状は両ファイルに同じモック `const REF_MOCK_ITEMS` をハードコピーしている状態で、データ共有は未対応。
編集機能（アイテム移動／追加／削除／リサイズ等）のプラン化と合わせて実データ対応を進める方針。

### 決定事項：候補 A（プロジェクトフォルダ内に専用 JSON）で進める

```
<project folder>/
├── laycat.project.json
├── shots/
├── status/
├── reels/
│   └── reels.json
├── submits/
├── reference/              ← 新規
│   ├── reference.json      ← アイテム座標・タイトル・group 等
│   └── images/             ← 貼り付けた画像ファイル
│       ├── <uuid>.jpg
│       └── ...
```

- 既存の `reels/reels.json` と同じパターン（`storage.loadReels` / `storage.saveReels`）を踏襲
- フォルダ運用（NAS 共有）・R2 運用 両方で動く
- `laycat.project.json` には混ぜない（巨大化防止・書き込み境界明確化）
- LayCAT・pmboard 両方が同じ `project.id` の `reference/reference.json` を読むので自動的に同一データを参照

### 実装ステップ（最小）

1. **storage API 追加**：
   - `storage.loadReference(pid)` → `reference/reference.json` を読む（無ければ空）
   - `storage.saveReference(pid, data)` → 書く（R2 なら PUT、フォルダなら書き込み）
   - LayCAT の既存 `loadReels` / `saveReels` の構造をコピーして `reference/` サブディレクトリに向ける
2. **画像保存**：`storage.putMedia('reference/images', fn, blob, {projectId})` で保存。ref を `reference.json` のアイテムに持たせる（既存 version.file ref と同じ流儀）
3. **LayCAT 側**：
   - `const REF_MOCK_ITEMS` を廃止
   - `renderProjReference` の冒頭で `await storage.loadReference(root.id)` → `state.refItems` にキャッシュ
   - 編集後は `storage.saveReference(root.id, state.refItems)` で保存
4. **pmboard 側**：
   - 同じ `loadReference` を pmboard の storage レイヤに実装（pmboard は既に project フォルダを FSA で読み書きできる）
   - 現在のプロジェクト（`DATA.project.id`）に対して `loadReference` を呼ぶ
5. **ビュー状態（tx/ty/scale）**：ユーザー個別で `localStorage.laycat_refView_{pid}` 保持（他ユーザーに影響させない）
6. **書き込み境界**：
   - `reference/reference.json` と `reference/images/*` のみ新規書込
   - 既存の `shots/` / `status/` / `submits/` / `laycat.project.json` / `reels.json` 等への副作用なし
   - `persist()`（REG 全体保存）は呼ばない

### 編集機能のプランと同時に設計する項目

- アイテムスキーマ（title/image/group、x/y/w/h、画像の ref、group の子アイテム紐付け）
- Undo/Redo のための履歴データ（memory のみ or ファイルに書くか）
- 競合解決（LayCAT・pmboard 両方から同時編集が起きたときの last-write-wins 等）
- マイグレーション：空の `reference.json` → 初期配置（空 or テンプレート）

### 影響範囲

- `laycat_dev.html`：`REF_MOCK_ITEMS` 削除、`renderProjReference` 書き換え、`storage` に 2 ヘルパ追加
- `pmboard_dev.html`：`REF_MOCK_ITEMS` 削除、`_refInit` 書き換え、storage ヘルパ追加
- プロジェクトフォルダ：新規に `reference/` サブディレクトリが作られる（既存プロジェクトは空から開始）

---

## （今後の TODO 追加はここに）

---

## 全解析（2026-11-25）で保留にした項目（優先度：高〜中）

全解析の判断事項のうち、2026-11-25 にユーザー判断で「保留」としたもの。着手時はプランで書き込み境界を明文化して合意を取ること。

### 1. パスワード変更・解除で shots/submits が再暗号化されない（データ消失の恐れ・高）
- パスワードを変更・解除しても、shots/*.json・submits/*.json・reels.json は旧鍵のまま残る。次回解錠で復号できず骨格だけになり、その状態で編集すると上書きで永久に消える。
- 解錠後に何か保存してから変更・解除した場合は、保存前の再読込が復号に失敗し、以後の編集が無通知で保存されない。
- 方針案：旧鍵で全ファイルを読み、読み込み完了を検証 → 新しい鍵（または平文）で全件書き直し → 最後に project.json。途中失敗なら project.json は書かない。ドライランで確認。
- 暫定案：v:4 プロジェクトでのパスワード変更・解除を一時停止する。
- 参照：全解析 storage#2（laycat_dev.html の openRename パスワード欄・persist 前の再読込・encryptShot/decryptShot）。

### 1-2. NAS の保存で変更が消える 2 件（高・2026-12-14 に発見・beta v0.6.0 で再現）
- **保存中の操作が残らない**：保存の読み書き中に次の操作をすると、その変更が「保存済み」と誤って記録され、同じショットを次に変えるまでファイルに残らない。
- **旧形式（v<4）を移行せずに編集すると、ほかのショットの動画一覧・コメントが消える**：起動時の案内で「後で」→ 1 ショットだけ編集。直前の内容は `laycat.project.conflict-*.json` に残る。
- どちらも R2 では v.2026.12.14.002 で対応済み。NAS は `_freezeOnSave()` を `return true` にすると有効になる（testenv で確認済み）。ユーザーの判断待ち。

### 2. 暗号化プロジェクトでも平文のまま残るファイル（中）
- status/（ステータス・履歴・メール）、audit/（メール・スタックトレース）、reference/items（資料テキスト）、milestones.json は暗号化されない。
- 参照：全解析 storage#15。

### 3. プロジェクト骨格（laycat.project.json）の楽観ロック（③と同根・中）
- 骨格の保存は丸ごと上書きのため、他の人の保存で R2 のステータス（骨格に inline）、プロジェクト設定（stages/statuses/stageColors）、メンバー（root.members → R2 の _access.json）が古い値に戻ることがある。
- **R2 は v.2026.12.14.002 で対応済み**（ステータスの別ファイル化・骨格の合流保存・`_access.json` の差分反映）。残りは NAS の骨格（プロジェクト設定・メンバー。ステータスは別ファイルなので対象外）。
- v.036 で削除記録（_tomb）の取り込みは対応済み。残りは `remote._rev > projRev` のときの骨格 3-way マージ（ルート設定・submitIds の和集合）と、R2 の status ファイル対応（③）。
- 参照：全解析 storage#6、modal#2、ステータス不反映③。

### 4. 会社休日カレンダーのテナント分離（中）
- 会社休日は全テナント共通の `companyHolidays/default` に保存されている。テナントごとに分ける場合、既存の default データの移行と、Firestore ルール（owner/admin の書き込み権限）を合わせて決める必要がある。
- 参照：全解析 auth#13。

### 5. Worker / Firestore ルールのセキュリティ修正（要デプロイ・高）
- 直すには Cloudflare Worker と Firestore ルールの変更＋本番デプロイが必要なため保留（2026-11-25 ユーザー判断）。
- 主な項目：
  - R2 トークンの送出先：ユーザー設定の r2Endpoint にそのまま Firebase の ID トークンを送っている（別の宛先に送られ得る）。pmboard の顧客 R2 対応も同じ論点（全解析 W#1・auth#4・pm#10）。
  - tenantId の自己書き換え：自分のユーザー文書の tenantId を書き換えて他テナントに入れる余地（W#2・auth#3）。
  - 招待（laynaAccess/invited）への自己登録（auth#2）、email_verified を見ていない（W#4）。
  - purge・_access.json の書き換えを owner に限定していない（Worker 側。画面側は v.036 で owner 限定済み）（W#5・modal#1）。
  - memberships の pid 衝突（W#6）、顧客 Worker のブートストラップ（W#7）、監査ログの汚染（W#8・#9）、キャッシュ（W#10）、サイズ上限（W#11）、キー衝突（W#12）。
  - loggedUsers の偽装・読み取り範囲（W#13・auth#5）、CORS と専用ドメイン（W#14）、ライセンス枠（auth#14）。
- 着手時：リポジトリ上で Worker／ルールの変更を用意 → テスト環境で確認 → デプロイはユーザーが行う。

### 6. byo_r2_setup.html の秘密鍵の扱い（高）
- 顧客 R2 のセットアップ手順で、サービスアカウントの秘密鍵を渡す手順になっている（全解析 W#3）。
- 対応案：ページの非公開化（または手順の差し替え）と、既に渡した鍵の失効を確認する。2026-11-25 ユーザー判断で保留。
