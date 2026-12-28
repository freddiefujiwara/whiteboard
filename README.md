# whiteboard — 通話ホワイトボード（表示側・最小試作）

Board JSON 共通ライブラリ（npm の `board-json` を 1.0.1 に固定）の Canvas 描画で1枚の図をほぼ全画面に表示します。保存側は
[whiteboard-gas](https://github.com/freddiefujiwara/whiteboard-gas) で、
Google Driveの `API/whiteboard/board.json` を読み書きします。

**閲覧には認証がないため、この版にはダミー情報だけを置いてください。**
仕事や通話の実データを入れる本番には認証を追加します。書き込みキーは
GASのスクリプトプロパティと権限のある呼び出し側だけで管理し、
フロント・公開ファイル・URL・チャットには入れません。

## 動き

- GASに最新版を聞き、新しい版のときだけ描き直します。
  デコード済みの画像は再利用します（最大24件）。
- 閲覧はアクティブ時でおおむね700msごと（応答が返ってから次へ、
  リクエストの重複なし）。しばらく更新がなければ1.8秒ごと、
  別タブでは停止します。
- `board.json` の形式は `{schema:1,demo:true,objects:[...]}`。
  省略時または `orientation: "landscape"` は1200×675、`orientation: "portrait"` は675×1200です。
  画面の縦横にかかわらず全体を等倍拡縮して中央に表示します。
  資料の向きは自動回転せず、PowerPointも同じ向きで保存します。
  PowerPointのファイル名は表示中の図の個別URLにあるIDを使った `<id>.pptx` です。IDを算出できないときは `whiteboard.pptx` になります。
   投稿は `schema:1` の `rect/text/line/image` と、`schema:2` の追加図形（ellipse/polygon）・要素アニメーションに対応します。表示画面はアニメーションを再生し、PPTとプレビューは時刻0を出力します。
  表示・投稿・PowerPoint保存は同じ共通ライブラリの `validateBoard` で検証し、
  表示とPowerPointは常に時刻0（アニメーションの静止状態）を使います。
  共通ライブラリが受け付ける schema 2（ellipse/polygon・アニメーション）も表示とPowerPoint保存はできますが、
  投稿での schema 2 有効化は別途承認後です。画像は外部URLではなく
  data URLで1ファイルに持ちます。
  共通ライブラリは npm の `board-json` を exact バージョン（現在 1.0.1）で依存に入れており、更新は package.json のバージョンを上げて lockfile を作り直します。
- Googleスライド連携、PNG生成、閲覧ログインは試作の対象外です。

## 開発

```sh
npm ci
npm test
BOARD_ENDPOINT='https://script.google.com/macros/s/<deployment>/exec' npm run build
```

出力 `dist/` がGitHub Pagesに載せる画面です。`BOARD_ENDPOINT` は
公開される閲覧用URLで、秘密値ではありません。

模擬GAS・配信APIでPC／スマホ幅の反映時間をローカル計測する場合（本番GASへの描画ログ送信なし、CIでも送信0を検証）:

```sh
npm run build
npx playwright install chromium
node scripts/browser.mjs
```

## 鍵の管理

表示・投稿・鍵のどこからでも、Google ログインは1回です。アプリのセッションはログインから30日間有効で、利用しても延長しません。Google の ID トークンは保存しません。鍵の管理は GAS が所有者向けとして発行したセッションに限り、共有リンクや旧閲覧セッションからは管理できません。ログアウトすると同じブラウザの他のタブもロックされ、GAS にそのセッションの失効をリクエストします。

鍵画面は表示・投稿と同じ origin（`/whiteboard/magic/`）にあり、GAS の管理 API で権限と現在のリンクを確認します。旧閲覧セッションだけが残っているブラウザでは、鍵画面で一度だけ Google ログインしてください。

## Staging CIT

共有ステージングは統一方式へ移行済みです。CIは `npm run test:staging-cit`（読み取り専用）で、実ステージングGASの認証・世代・スコープ・履歴の内容ハッシュと順序・キュー・拒否応答を確認し、検証済みの履歴を読み取り専用の配信fixtureとして実ステージング画面のPC/スマホ表示を確認します。本番配信URLには通信せず、実ステージングのデータも書き換えません。投稿・編集・削除・復旧の結合テストは通常CIの独立loopback CITで維持します。

旧実ステージングへの投稿・編集・削除を行う試験および独立 `/unified-stage/` 画面は廃止しました。実ステージング試験は読み取り専用です。通常画面の変更操作とエラー経路は以下の独立CITで検証します。

### 統一履歴の通常画面 UI 回帰（読み取りモデル）

`npm run test:unified-ui-e2e` は通常の表示・投稿・鍵画面をローカルの合成統一履歴に接続し、認証と再読み込み、SSE通知とポーリング、画像・文字・50件描画、PPT、縦横の比率、TVとスマホ、鍵管理・タブ間退出、端末ナビゲーションの配置を確認します。統一履歴への書き込みや実認証情報を一切使用せず、旧通信RPCを拒否します。ブラウザには他オリジンへの通信を許可せず、Googleログイン画面も合成します。変更操作・競合・GAS保留・復旧は以下の実ソースを使ったloopback CITが担当します。

### 統一履歴の独立ブラウザCIT（通常CI）

既存の `npm run test:unified-production-cit` は dotfiles #75 と whiteboard-gas #41 の固定ソースで、通常画面と世代付き統一履歴の基本連携を検証します。この試験は維持します。

別の `npm run test:unified-witness-cit` は dotfiles #76（`aa14ad40b233ee563fddbf4d1532555677e4e2ca`）、whiteboard-gas #42（`70f901aa673e328b0b76e8f2e12421263bb2a22c`）の実ソース14ファイルを個別の sparse checkout から読み、各SHA-256一致後だけ起動します。通常のCIビルドを使い、配信・GAS VM・独立した永続証明局の3者をloopback内で接続します。2ブラウザで通常投稿、同一ID編集、共有/端末内移動、PPT、最後の削除、配信停止時のGAS保留（投稿・編集・削除各1件）、再起動後の順序付き再処理と証明済み確定を確認します。応答喪失とプロセス再起動も含みます。秘密鍵は試験中に生成し、GASは合成Drive等のみ、ブラウザは他のオリジンを遮断します。本番・共有ステージング・本物の認証情報やデータは使用しません。このCITは本番移行許可や本番での動作確認に代わるものではありません。

ローカル実行（対応する固定checkoutと通常ビルドの絶対パスを指定、Chromium導入済みとする）:

```sh
WHITEBOARD_WITNESS_DOTFILES_CHECKOUT=/path/to/dotfiles WHITEBOARD_WITNESS_GAS_CHECKOUT=/path/to/whiteboard-gas UNIFIED_PRODUCTION_FRONTEND_OUT=/path/to/whiteboard/dist npm run test:unified-witness-cit
```

### 独立リアルタイムCIT（通常CI）

`npm run test:realtime-cit` は上記の `test:unified-witness-cit` の別名です。実配信・GAS VM・独立証明局の統一履歴で、端末間のSSE切断、表示保持、ポーリング回復、SSE再接続、GAS確定前の証明済み配信を検証します。旧配信APIのテストを本番アプリから呼び出すことはありません。

## テレビ表示

テレビのブラウザでは、スクリーンセーバー対策（Wake Lock、無音ループ動画、30秒ごとの1px微小更新）が自動で有効になります。判定できないテレビでは URL に `?tv=1` を付けてください。PC・スマホでは既定で無効で、バナーの画面アイコンを押して点灯させてもWake Lockだけを使い、無音動画・タイマー・全画面化はしません（電池や描画への影響を抑えます）。テレビ本体の無操作タイマーがブラウザより優先される機種では止められないため、その場合はテレビ側のスクリーンセーバー／自動電源オフ設定を変更してください。

## 統一履歴・個別URL

図は一つの順序付き履歴として管理されます。最新は残っている履歴の末尾です（空なら図なし）。全ての図に安定した個別URL `/whiteboard/<id>` が付き、同じURLの編集でもID・順序は変わりません。内容確認用の `contentId` は編集に応じて変わります。ログイン必須で、IDだけでは閲覧できません。

左右の矢印は端末内の表示切り替えのみです。十分な横余白がない場合は下部に端末専用矢印を表示します。上部の「共有移動」は別の操作で、最大20件の実際の図から直接指定します。共有移動は投稿・編集・削除や履歴末尾の変更ではありません。ネットワークが失われた場合、現在表示済みの確認済み図を保持し、復帰後の読取で更新します。読み取り未確認の図やGAS保留の仮データは表示しません。

## 投稿・同じURLで編集・削除

通常投稿と、空き枠がある場合の履歴追加は、順序付き履歴の末尾へ追加します。履歴満杯での通常投稿は最古IDの削除を明示確認する必要があります。空き枠限定の追加では既存図を追い出しません。JSON編集と文字の直接編集は同一ID・比較版を使います。削除は選んだIDだけに適用し、削除したIDの自動復活は行いません。

通常画面は認証済みの統一通信・世代・スコープを確認してから通信し、`journal_read_view`、`history_get`、`show_history`、`journal_apply` を使います。通信断では確認済みGASから読み取り、保存は同一操作IDと同一世代/比較基準でGAS保留へ送れます。保留を確定扱いせず、配信の復旧時に正確な操作を再確認します。競合や拒否は上書きしません。未知/旧/凍結/不一致の通信方式ではネットワーク書き込みを許可しません。

未送信入力と送信結果未確定の操作は端末に保持します。旧方式のIndexedDB下書きは自動再送・削除しません。過去に確認されたスコープが現在と一致する場合、未送信入力表示から旧下書きの控えを読み取り専用で確認できます。不明なスコープの原文は表示せず保留します。旧下書きが残る場合は確認できるまで閲覧のみとなります。

## 実環境への変更

CIのloopback試験は独立した合成データと固定ソースで実行され、本番・共有ステージングへの書込を行いません。実ステージングの試験も読み取り専用です。本番の統一履歴運用は別途確認済みの世代・配信/GAS認証設定・運用手順に従います。


### Schema 2 rollout

Before deploying this frontend, deploy the schema 2 validators to the GAS
adapter and unified distributor together while writes are fenced, verify their
existing v1 history digests and the common schema 2 digest, then restore writes
and deploy this frontend last. Do not roll a backend or frontend back to a v1-only
reader after accepting schema 2 records. No changes to the existing v1 canonical
shape, generation, operation IDs, CAS, authentication or witness contract are
required. Companion changes: dotfiles #91 and whiteboard-gas #48.

The separate schema 2 browser CIT uses the exact pinned source commits from
those merged PRs and the existing synthetic local witnessed fixture; the prior v1 CIT
is retained. The test fixture is the actual Faceboard 1.0.5 idle board from
`public/initial-boards.js` at commit `11b3f64093b703bec6df4a1b805517ca8feabf75`.
