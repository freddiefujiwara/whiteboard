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
  固定座標1200×675で `rect/text/line/image` に対応します。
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
