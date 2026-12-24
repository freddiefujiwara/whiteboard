# whiteboard — 通話ホワイトボード（表示側・最小試作）

Fabric.jsで1枚の図をほぼ全画面に表示します。保存側は
[whiteboard-gas](https://github.com/freddiefujiwara/whiteboard-gas) で、
Google Driveの `API/whiteboard/board.json` を読み書きします。

**閲覧には認証がないため、この版にはダミー情報だけを置いてください。**
仕事や通話の実データを入れる本番には認証を追加します。書き込みキーは
GASのスクリプトプロパティと権限のある呼び出し側だけで管理し、
フロント・公開ファイル・URL・チャットには入れません。

## 動き

- GASに最新版を聞き、新しい版のときだけ描き直します。
  変更されていない描画オブジェクトと画像は再利用します。
- 閲覧はアクティブ時でおおむね700msごと（応答が返ってから次へ、
  リクエストの重複なし）。しばらく更新がなければ1.8秒ごと、
  別タブでは停止します。
- `board.json` の形式は `{schema:1,demo:true,objects:[...]}`。
  省略時または `orientation: "landscape"` は1200×675、`orientation: "portrait"` は675×1200です。
  画面の縦横にかかわらず全体を等倍拡縮して中央に表示します。
  資料の向きは自動回転せず、PowerPointも同じ向きで保存します。
   `rect/text/line/image` に対応します。
  Fabric.jsの内部JSONを無制限に受け付けるのではなく、許可した
  部品だけを同じ描画ライブラリで扱います。画像は外部URLではなく
  data URLで1ファイルに持ちます。
- Googleスライド連携、PNG生成、閲覧ログインは試作の対象外です。

## 開発

```sh
npm ci
npm test
BOARD_ENDPOINT='https://script.google.com/macros/s/<deployment>/exec' npm run build
```

出力 `dist/` がGitHub Pagesに載せる画面です。`BOARD_ENDPOINT` は
公開される閲覧用URLで、秘密値ではありません。

模擬GASでPC／スマホ幅の反映時間を測る場合:

```sh
npm run build
npx playwright install chromium
node scripts/browser.mjs
```

## Staging CIT

`npm run test:staging-cit` はデプロイ済みステージング画面だけを開き、外部通信をすべて遮断して固定の synthetic board を保存・表示・再保存する再現性確認です。本番画面・本番GAS・実トークンには接続しません。CIではステージングデプロイ後にだけ実行します。

## テレビ表示

テレビのブラウザでは、スクリーンセーバー対策（Wake Lock、無音ループ動画、30秒ごとの1px微小更新）が自動で有効になります。判定できないテレビでは URL に `?tv=1` を付けてください。PC・スマホでは既定で無効で、バナーの「☀」で有効にしてもWake Lockだけを使い、無音動画・タイマー・全画面化はしません（電池や描画への影響を抑えます）。テレビ本体の無操作タイマーがブラウザより優先される機種では止められないため、その場合はテレビ側のスクリーンセーバー／自動電源オフ設定を変更してください。

## 履歴

表示した図はブラウザのIndexedDBに直近20世代まで保存されます（同じ図は重複保存しません）。バナーの左右矢印（◀ ▶）で前後の版へすぐ切り替わり、裏で現在の版として同期されます（失敗時は再送）。同じ端末からの同期応答では現在の履歴位置を変えず、連続操作の同期は順番に行います。
