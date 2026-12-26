# 納税スケジュール (nozei-schedule)

個人事業の納税予定（市民税・県民税 / 所得税予定納税 / 個人事業税 など）を
管理する小さな Web アプリ。複数デバイスから同じデータを見られるよう、
データは Cloudflare KV に保存する。

- フロント: Vite + React 19 + TypeScript / UI は HeroUI v3（Tailwind CSS v4）
- API: Cloudflare Pages Functions (`functions/api/`)
- 保存: Cloudflare KV（スケジュール全体を1個のJSONドキュメントで保持）
- 認証: 本番は Cloudflare Access（Zero Trust）をホスト名全体に適用済み。
  アプリ層はさらにパスキー(WebAuthn/FIDO2) を主、リカバリコード（旧称パスフレーズ）を保険に、
  二重で認証する。ログイン成功で HMAC 署名セッショントークンを発行し `Authorization: Bearer` で送る。
  `functions/_lib/cfAccess.ts` の `cfAccessEmail()` は `Cf-Access-Jwt-Assertion`（または
  `CF_Authorization` クッキー）の JWT を、チームの JWKS で署名検証し、`aud`・`iss`・期限を確かめてから
  email を取り出す。`CF-Access-Authenticated-User-Email` ヘッダーは読まない。
  設定は `wrangler.toml` の `[vars]`（`CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD`。AUD はカンマ区切りで複数可）。

## 機能

- 納付予定の追加 / 編集 / 削除
- 納付書の画像・動画から AI（Gemini）で予定を取り込み
- 支払済みチェック、期限超過のハイライト、「次の納付」表示
- 年間合計 / 確定分 / 予測分 / 残り（未払い）の集計
- 税目カテゴリの色分け、概算（「約」「〜月ごろ」）表記
- JSON 書き出し / 読み込み（バックアップ・端末移行用）

## アーキテクチャ方針

保存層は `ScheduleRepository` インターフェース（`src/lib/repository.ts`）で
抽象化している。今は KV を叩く `RemoteRepository` 実装のみだが、将来 Turso 等へ
移行する場合も実装を1つ足して差し替えるだけで UI は無変更で済む。

## ローカル開発

Node.js 22.19.0 以上が必要（これより古いと wrangler が起動しない）。

```bash
npm install

# 1) UIだけ素早く確認（APIは動かない。認証ゲートが出る）
npm run dev

# 2) フルスタック（API + KV エミュレート）で確認
cp .dev.vars.example .dev.vars   # APP_PASSPHRASE を好きな値に
npm run preview                  # build して wrangler pages dev で起動
```

`npm run preview` は `wrangler pages dev` を使うため、ローカルでも KV と
Functions が動く。ブラウザでリカバリコード（`.dev.vars` の `APP_PASSPHRASE`）を入力して接続する。
ログインには `SESSION_SECRET` も要る。

### テスト

集計・保存・API は vitest、画面の通しは Playwright でテストしている。

```bash
npm test          # vitest
npm run test:e2e  # Playwright（build → wrangler pages dev を自動起動）
```

E2E は `.dev.vars` を必要としない。認証情報は `playwright.config.ts` が
`wrangler pages dev --binding` で渡し、上書きした 3 変数
（`APP_PASSPHRASE` / `SESSION_SECRET` / `ANALYZER_API_KEY`）は `.dev.vars` の値より
優先される（wrangler 4.136.2 で実測。公開仕様ではないので、wrangler 更新後に
ローカルだけ落ちるようになったらまずここを疑う）。
おかげで CI でもそのまま動き、開発者ごとのパスフレーズにも左右されない。

`@types/node` は CI とデプロイの Node バージョン（`ci.yml` / `deploy.yml` の
`node-version`）に合わせて 22 系に固定している。型定義のほうが新しいと、実行環境に
存在しない API を書いても型検査が通ってしまうため。Node を上げるときは両方揃える。

E2E 用サーバは毎回新規に起動する。別途 `wrangler pages dev` を 8791 で上げていると
ポート衝突で起動に失敗するので、先に止めること。

## Cloudflare へのデプロイ

前提: Cloudflare アカウントと `wrangler`（`npm i -g wrangler` 済み、または `npx wrangler`）。

```bash
# 0) ログイン
wrangler login

# 1) KV 名前空間を作成し、出力された id を wrangler.toml の
#    [[kv_namespaces]] の id に貼り付ける
wrangler kv namespace create SCHEDULE_KV

# 2) Secret を登録（どちらも十分長いランダム値を。SESSION_SECRET はセッションの署名鍵）
wrangler pages secret put APP_PASSPHRASE
wrangler pages secret put SESSION_SECRET
wrangler pages secret put ANALYZER_API_KEY   # 任意。無ければ画像の読み取りは見本を返す

# 3) 初回のみ手動デプロイ（プロジェクト作成のため）
npm run deploy
```

> **通常のデプロイは自動**: main へのマージで `.github/workflows/deploy.yml` が
> 「標準CI → Cloudflare Pages デプロイ → 疎通確認」を自動実行する
> （[ci-standard の CD標準](https://github.com/sinoda1114/ci-standard/blob/main/docs/CD.md)）。
> ローカルでの `npm run deploy` 手動実行は原則廃止。緊急再デプロイは
> Actions タブ → Deploy → Run workflow（main のみ有効）。
> ロールバックは `npx wrangler pages deployment rollback`。

### プレビューの保存先

`wrangler.toml` の `[env.preview]` で、プレビューは本番の KV につながらないようにしている
（本番の id を書くとテストが落ちる）。プレビュー専用の KV を使うときは次のようにする。

```bash
wrangler kv namespace create nozei-schedule-preview
```

出力された id で、`[env.preview]` の `kv_namespaces = []` を消し、末尾に次を足す。

```toml
[[env.preview.kv_namespaces]]
binding = "SCHEDULE_KV"
id = "<プレビュー用の id>"
```

設定はデプロイした時点のものが使われるため、以前に作ったプレビューは古い保存先のまま動く。

## データとバックアップ

- 実データは KV に1個の JSON として入る。キーは Access の利用者なら `schedule:doc:<email>`、
  アプリの認証だけなら `schedule:doc`。
- アプリの「⋯」メニューから JSON エクスポート/インポートが可能。
  端末移行や手動バックアップに使える。
- 初回など空のときは「サンプルを読み込む」で初期予定（`src/lib/seed.ts`）を投入できる。

## セキュリティ注意

- アクセス制御は Cloudflare Access（ホスト名全体）+ アプリ層のパスキー/リカバリコードの二重。
  リカバリコードが漏れたら `APP_PASSPHRASE` と `SESSION_SECRET` の両方を更新する
  （発行済みのセッションは 30 日有効で、`SESSION_SECRET` を変えないと無効にならない）。
- ブラウザ側はセッショントークンを `localStorage` に保持する（共有PCではログアウトで消去）。
- 機密度の高い個人情報（口座番号など）は登録しない想定。金額と予定の管理に留める。
