import os from "node:os";
import path from "node:path";

export function getCursorProjectsDir() {
  return (
    process.env.CURSOR_PROJECTS_DIR ??
    path.join(os.homedir(), ".cursor", "projects")
  );
}

export function getCursorCliChatsDir() {
  return (
    process.env.CURSOR_CLI_CHATS_DIR ??
    path.join(os.homedir(), ".cursor", "chats")
  );
}

export function getWorkspaceStorageDir() {
  return (
    process.env.CURSOR_WORKSPACE_STORAGE_DIR ??
    path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Cursor",
      "User",
      "workspaceStorage",
    )
  );
}

export function getCursorGlobalStateDbPath() {
  return (
    process.env.CURSOR_GLOBAL_STATE_DB ??
    path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Cursor",
      "User",
      "globalStorage",
      "state.vscdb",
    )
  );
}

export function getCodexHomeDir() {
  return process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
}

export function getCodexStateDbPath() {
  return process.env.CODEX_STATE_DB ?? path.join(getCodexHomeDir(), "state_5.sqlite");
}

export function getOpenCodeDbPath() {
  return process.env.OPENCODE_DB_PATH ??
    path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "opencode", "opencode.db");
}
