---
name: cursor-chat-search-cli
description: Use the cursor-chat-search CLI included in this repository to search, list, and inspect Cursor, Cursor CLI, and Codex chat transcripts stored on disk. Trigger when asked to find a past chat, filter by workspace, list sessions, inspect a transcript or message, or return transcript results as JSON, including commands written with the recommended ccs shell alias. Keep transcript access local and read-only.
---

# Cursor Chat Search CLI

Use this skill to retrieve historical Cursor/Codex conversations from the local
`cursor-chat-search` repository. The tool reads transcript files and metadata; it
does not modify them or send their contents over the network.

## Run the CLI

Locate the checkout root by finding the directory whose `package.json` has
`name: "cursor-chat-search"`; use the current directory when it is already that
checkout. In the original workspace this is
`/home/yukinui/dev/cursor-chat-search`. Run commands from the resolved root,
not from the installed skill directory.

- Prefer the installed `cursor-chat-search` executable when available.
- Otherwise run `pnpm run cli <command>`. This compiles the CLI before running it; do not insert a standalone `--`, because this repository passes it through to the CLI parser.
- If the CLI source or generated output may be stale, run `pnpm run cli:build` first.

Use `--json` when another agent or script must consume the result. Quote queries
and IDs containing shell-sensitive characters.

## Use the `ccs` alias

Treat `ccs` as an alias for `cursor-chat-search`. When a user gives a command
starting with `ccs`, apply the same command and option handling described here:

```bash
ccs search "MCP" --json --limit 20
ccs sessions --target cursor-chat-search --limit 5
ccs detail project/cursor-chat-search/<session-id> --full
```

Recommend configuring the alias without overwriting the existing shell startup
file:

```bash
# zsh
echo "alias ccs='cursor-chat-search'" >> ~/.zshrc
source ~/.zshrc

# bash
echo "alias ccs='cursor-chat-search'" >> ~/.bashrc
source ~/.bashrc
```

Avoid adding the same alias repeatedly when it is already present.

## Search conversations

Run:

```bash
cursor-chat-search search "<query>" [--target <workspace>] [--limit <number>] [--full] [--json]
```

The search is case-insensitive. `--target` performs a substring filter across
the source, project name, workspace directory name, and workspace path. Without
`--full`, return up to three snippets per matching chat; with `--full`, return
every matching message with its complete text. `--limit` limits chats, not
individual matches. Use the result's `source/project/id` as the stable ID for a
follow-up detail request.

Examples:

```bash
cursor-chat-search search "Next.js error" --target cursor-chat-search --limit 10
cursor-chat-search search "MCP" --json --limit 20
cursor-chat-search search "MCP" --target cursor-chat-search --full --limit 5
```

## List and inspect sessions

List sessions, newest first:

```bash
cursor-chat-search sessions [--target <workspace>] [--limit <number>] [--json]
```

Inspect a session with its full ID, optionally selecting a source line:

```bash
cursor-chat-search detail <source>/<project>/<session-id> [lineNum] [--full] [--json]
```

Valid sources are `project`, `cli`, and `codex`. The legacy
`<project>/<session-id>` form resolves as a `project` transcript. A bare session
ID is accepted only when it matches exactly one source; use the full ID when it
is ambiguous. Detail output uses 140-character previews by default. Add
`--full` for all message text, or provide `lineNum` to print one message in
full. In JSON mode, session messages use `preview` by default and `text` with
`--full`.

Examples:

```bash
cursor-chat-search sessions --target cursor-chat-search --limit 5
cursor-chat-search sessions --target cursor-chat-search --json
cursor-chat-search detail project/cursor-chat-search/<session-id> --full
cursor-chat-search detail codex/cursor-chat-search/<session-id> 42 --json
```

## Data locations and overrides

The CLI reads these local sources by default:

- Cursor project transcripts: `~/.cursor/projects`
- Cursor CLI chats: `~/.cursor/chats`
- Cursor workspace metadata: `~/Library/Application Support/Cursor/User/workspaceStorage`
- Cursor titles: `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`
- Codex metadata: `~/.codex/state_5.sqlite`
- Codex rollout files: `~/.codex/sessions/YYYY/MM/DD/`

When data is stored elsewhere, set the relevant variable for the command:

```bash
CURSOR_PROJECTS_DIR=/path/to/projects cursor-chat-search sessions --json
CURSOR_CLI_CHATS_DIR=/path/to/chats cursor-chat-search sessions --json
CURSOR_WORKSPACE_STORAGE_DIR=/path/to/workspaceStorage cursor-chat-search sessions --json
CURSOR_GLOBAL_STATE_DB=/path/to/state.vscdb cursor-chat-search sessions --json
CODEX_HOME=/path/to/.codex cursor-chat-search sessions --target codex --json
CODEX_STATE_DB=/path/to/state_5.sqlite cursor-chat-search sessions --target codex --json
```

If no result appears, first verify the relevant source path and then broaden or
remove `--target`. If a result is found but detail fails, copy the exact full ID
from the search/session output instead of guessing the project segment.

## Repository development commands

Use `pnpm` for repository scripts:

```bash
pnpm install
pnpm dev
pnpm build
pnpm start
pnpm run lint
pnpm test
```

Keep transcript and Cursor storage access read-only. Do not add telemetry,
uploads, or network calls involving transcript contents.
