# Cursor Chat Search

Cursor と Codex のチャット transcript をローカルで検索するためのプライベートなツールです。

このアプリはローカルマシン上の Cursor / Codex transcript ファイルを読み取り、ローカルでパースして、過去のチャットセッションを Next.js の Web UI または小さな CLI から検索できるようにします。Cursor / Codex の transcript storage は変更しません。

## 機能

- ローカルの Cursor project transcript JSONL、Cursor CLI 版チャット履歴、Codex CLI 版チャット履歴を検索できます。
- `--target` で workspace/project ごとに結果を絞り込めます。
- workspace のチャットセッション一覧を表示できます。
- `--json` でエージェントが扱いやすい CLI 出力にできます。
- `--full` でメッセージ本文を切り詰めずに全文表示できます。
- transcript データはすべてローカルに留めます。

## 必要なもの

- Node.js
- pnpm
- `~/.cursor/projects` 配下の Cursor project transcript データ
- `~/.cursor/chats` 配下の Cursor CLI 版 chat データ
- `~/.codex/state_5.sqlite` と `~/.codex/sessions` 配下の Codex chat データ

## インストール

```bash
pnpm install
```

## Agent skill

このリポジトリには、ローカルの Cursor / Codex transcript を検索する
`cursor-chat-search-cli` skill を `.agents/skills/cursor-chat-search-cli/` に同梱しています。
Agent Skills の標準探索場所に配置しているため、このリポジトリを開いたエージェントから利用できます。

GitHub から project scope にインストールする場合:

```bash
npx skills add sino-s/cursor-chat-search --skill cursor-chat-search-cli --agent codex --copy --yes
```

Codex の global skill としてインストールする場合は `--global` を追加します:

```bash
npx skills add sino-s/cursor-chat-search --skill cursor-chat-search-cli --agent codex --global --copy --yes
```

## 推奨 alias

CLI を短く呼び出すため、利用している shell の設定ファイルに `ccs` alias を追加できます。
既存の設定を上書きしないように追記し、同じ alias が既にある場合は重複追加しないでください。

zsh の場合:

```bash
echo "alias ccs='cursor-chat-search'" >> ~/.zshrc
source ~/.zshrc
```

bash の場合:

```bash
echo "alias ccs='cursor-chat-search'" >> ~/.bashrc
source ~/.bashrc
```

以降は `cursor-chat-search` の代わりに `ccs` を使えます。skill も `ccs search ...`、
`ccs sessions ...`、`ccs detail ...` のような alias 経由のコマンドを同じ CLI として扱います。

## Web アプリ

ローカルの Next.js アプリを起動します。

```bash
pnpm dev
```

Next.js が表示した URL をブラウザで開いてください。

production mode でビルドして起動する場合:

```bash
pnpm build
pnpm start
```

## CLI

CLI は Web サーバーを起動しなくても使えます。各コマンドは Node.js process を起動し、ローカルの Cursor / Codex ファイルを読み取り、結果を出力して終了します。

`cursor-chat-search` コマンドとして使う場合は、先に CLI をビルドしてグローバル登録します。

```bash
./node_modules/.bin/tsc -p tsconfig.cli.json
pnpm add --global /path/to/cursor-chat-search
```

pnpm 11 では `pnpm link --global` が失敗する環境があるため、ローカル checkout を絶対パスで `pnpm add --global` します。

transcript を検索する:

```bash
cursor-chat-search search "Next.js エラー" --target cursor-chat-search --limit 10
cursor-chat-search search "MCP" --json --limit 20
cursor-chat-search search "MCP" --target cursor-chat-search --full --limit 5
```

`search --full` はマッチしたメッセージをチャットあたり3件ではなくすべて出力し、`snippet` フィールドにクエリ周辺の抜粋ではなく全文を入れます。`--json` と併用した場合も `snippet` が全文になります。

workspace のセッション一覧を表示する:

```bash
cursor-chat-search sessions --target cursor-chat-search --limit 5
cursor-chat-search sessions --target cursor-chat-search --json
```

`sessions` は transcript JSONL ファイルの更新時刻を `lastUpdatedAt` として出力し、最近更新されたセッションから順に表示します。

transcript の詳細と、source line を指定したメッセージ全文を表示する:

```bash
cursor-chat-search detail <source>/<project>/<session-id>
cursor-chat-search detail <source>/<project>/<session-id> --full
cursor-chat-search detail <source>/<project>/<session-id> 42
cursor-chat-search detail <source>/<project>/<session-id> 42 --json
```

`source` は `project`、`cli`、`codex` です。従来どおり `detail <project>/<session-id>` も受け付けますが、その場合は `project` として解決します。`detail` はデフォルトで各メッセージを140文字の preview で表示します。`--full` を付けると一覧でも全文を表示し、`--json` では `preview` の代わりに `text` フィールドで返します。`detail <id> <lineNum>` はもともと単一メッセージを全文表示するため、`--full` は不要です。

ビルド後の実行ファイルは `dist/cli/search.js` です。`package.json` には local linking 用の `cursor-chat-search` bin も定義されています。

## 設定

デフォルトでは、Cursor / Codex の標準的なローカルパスから読み取ります。

- Project transcripts: `~/.cursor/projects`
- CLI chats: `~/.cursor/chats`
- Workspace metadata: `~/Library/Application Support/Cursor/User/workspaceStorage`
- Cursor chat titles: `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`
- Codex thread metadata: `~/.codex/state_5.sqlite`
- Codex rollout JSONL: `~/.codex/sessions/YYYY/MM/DD/rollout-...jsonl`

Project transcript のチャット一覧に表示されるタイトルは、読める場合は `state.vscdb` の composer headers から取得します。DB が存在しない、読めない、または該当する composer header が見つからない場合は、従来どおり transcript 内の先頭ユーザーメッセージから作ったタイトルに fallback します。Cursor CLI 版は `~/.cursor/chats/<workspace-hash>/<chat-id>/meta.json` のタイトルを優先し、本文は同じディレクトリの `store.db` から読み取ります。Codex 版は `~/.codex/state_5.sqlite` の `threads` テーブルからタイトル・workspace・rollout JSONL path を読みます。旧 rollout は `event_msg` の `user_message` / `agent_message`、新 rollout は `response_item` の `message` と `role` / `content[]` を検索対象にします。新形式の注入メタデータは本文から除外します。Web/CLI の結果では保存元のタイトルを主タイトルとして表示し、先頭ユーザーメッセージ由来のタイトルも `first` / `firstMessageTitle` として残します。

環境変数で読み取り先を上書きできます。

```bash
CURSOR_PROJECTS_DIR=/path/to/projects pnpm dev
CURSOR_CLI_CHATS_DIR=/path/to/chats pnpm dev
CURSOR_WORKSPACE_STORAGE_DIR=/path/to/workspaceStorage cursor-chat-search sessions --json
CURSOR_GLOBAL_STATE_DB=/path/to/state.vscdb cursor-chat-search sessions --json
CODEX_HOME=/path/to/.codex cursor-chat-search sessions --target codex --json
CODEX_STATE_DB=/path/to/state_5.sqlite cursor-chat-search sessions --target codex --json
```

## 開発

lint を実行する:

```bash
pnpm run lint
```

このプロジェクトは TypeScript と Next.js App Router を使っています。ローカルの Cursor / Codex データを読む処理は、server-side code または Node.js CLI code に置いてください。
