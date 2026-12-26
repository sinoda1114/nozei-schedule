# Nozei Schedule — プロジェクト指示

Nozei Schedule（Cloudflare Pages + Vite + TS）の AI 向けプロジェクト指示。

## 運用ルール（HOW）の正本

このプロジェクトの開発フロー（worktree / PR / 2 段ゲート / デプロイ規律 / GitHub 正本 / Issue・Project タスク管理 / 供給網デフォルト）は、**本リポの `notes/`** を正本とする。
同じ挙動規律は `~/.claude` グローバルにも既定として入っているため、自分の端末の全 PJ に自動適用される。
**ここには挙動の再説明を書かない**（重複・ドリフト防止）。このファイルは**このプロジェクト固有の値だけ**を持つ。

- 開発フロー詳細: `notes/dev-workflow-multiagent.md`
- タスク管理詳細: `notes/task-management-issue-workflow.md`
- 既存 PJ への適用ガイド: `notes/apply-to-existing-project.md`

## このプロジェクト固有の値

| 項目 | 値 |
|---|---|
| リポ実体 dir（統合＋デプロイ専用・ここで機能開発しない） | `~/dev/nozei-schedule` |
| GitHub | `sinoda1114/nozei-schedule` |
| スタック | Cloudflare Pages + Vite + TypeScript + vitest（E2E: Playwright）/ KV |
| デプロイ基盤 | Cloudflare Pages。main へのマージで GitHub Actions（`deploy.yml`）が自動デプロイする。下記参照 |
| 本番 URL | https://nozei-schedule.pages.dev （独自ドメインがあれば差し替え） |
| タスク正本 | GitHub Issue / Project「Nozei Schedule Tasks」 |

### デプロイ（main へのマージで自動）
- `.github/workflows/deploy.yml` が「標準CI → `wrangler pages deploy` → 疎通確認」を実行する。Cloudflare 側の git 連携は使わないため、PR ごとのプレビュー URL は無い。
- 手動の `npm run deploy` は使わない（本番の経路を1つに保つ）。緊急の再デプロイは Actions → Deploy → Run workflow（main のみ有効）。
- マージ後は Deploy の成否を確認する。

## dev 規律

- dev サーバ（`npm run dev` = vite）起動中に `dist` / `.wrangler` を消したり本番ビルドを実行しない。dev は 1 つ。
- AI 検証は `npx tsc --noEmit` / `npm run test`（vitest）/ `npm run build` で行う（手動確認をユーザーに丸投げしない）。
- **`.dev.vars` は触らない・中身を出力しない**（Cloudflare のローカル秘密。本番の env / secret は Cloudflare ダッシュボード / `wrangler secret` が正本）。`.dev.vars.example` がテンプレ。
- シークレット（API キー・トークン・KV id）はログ / 出力に出さない。必要なら redact する。

## テストの絞り込み実行（Vitest）

- 作業中の確認は、影響を受けるテストだけに絞ってよい。
  - `npx vitest run --changed`: 未コミットの変更が影響するテスト
  - `npx vitest run --changed origin/HEAD`: 既定ブランチとの差分が影響するテスト
  - Vitest 5.1 以上のみ: `npx vitest run --since-last-run`（前回実行以降の変更と前回の失敗。実験的機能。4.x 以下では `Unknown option` で止まる）
- push 前・CI では絞らず全件を流す。
