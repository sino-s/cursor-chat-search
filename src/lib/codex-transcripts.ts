import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { getCodexStateDbPath } from "./paths";
import type { Transcript, TranscriptMessage } from "./transcripts";

type CodexThreadRow = {
  id?: unknown;
  rollout_path?: unknown;
  cwd?: unknown;
  title?: unknown;
  first_user_message?: unknown;
  created_at_ms?: unknown;
  updated_at_ms?: unknown;
  recency_at_ms?: unknown;
};

type CodexRolloutLine = {
  timestamp?: unknown;
  type?: unknown;
  payload?: unknown;
};

type CodexEventPayload = {
  type?: unknown;
  message?: unknown;
};

const execFileAsync = promisify(execFile);
const SQLITE_OUTPUT_MAX_BUFFER = 50 * 1024 * 1024;

export async function readCodexTranscripts(
  stateDbPath = getCodexStateDbPath(),
): Promise<Transcript[]> {
  const rows = await readCodexThreadRows(stateDbPath);
  const transcripts = await Promise.all(rows.map(readCodexTranscript));

  return transcripts.filter((transcript): transcript is Transcript => transcript !== null);
}

async function readCodexThreadRows(stateDbPath: string): Promise<CodexThreadRow[]> {
  try {
    const { stdout } = await execFileAsync(
      "sqlite3",
      [
        "-json",
        stateDbPath,
        [
          "PRAGMA query_only = ON;",
          "SELECT id, rollout_path, cwd, title, first_user_message,",
          "created_at_ms, updated_at_ms, recency_at_ms",
          "FROM threads",
          "WHERE rollout_path <> ''",
          "ORDER BY COALESCE(recency_at_ms, updated_at_ms, created_at_ms, 0) DESC;",
        ].join(" "),
      ],
      { maxBuffer: SQLITE_OUTPUT_MAX_BUFFER },
    );

    return JSON.parse(String(stdout || "[]")) as CodexThreadRow[];
  } catch {
    return [];
  }
}

async function readCodexTranscript(row: CodexThreadRow): Promise<Transcript | null> {
  if (typeof row.id !== "string" || typeof row.rollout_path !== "string") {
    return null;
  }

  const filePath = row.rollout_path;
  const [content, fileStats] = await Promise.all([
    readFile(filePath, "utf8").catch(() => null),
    stat(filePath).catch(() => null),
  ]);

  if (!content) {
    return null;
  }

  const messages = content
    .split(/\r?\n/)
    .map((line, index) => parseCodexRolloutLine(line, index + 1))
    .filter((message): message is TranscriptMessage => message !== null);

  if (messages.length === 0) {
    return null;
  }

  const workspacePath = typeof row.cwd === "string" && row.cwd.trim() ? row.cwd.trim() : null;
  const directoryName = workspacePath ? path.basename(workspacePath) : "codex";
  const project = directoryName || "codex";
  const firstMessageTitle = buildTitle(messages);
  const title =
    readNonEmptyString(row.title) ??
    readNonEmptyString(row.first_user_message) ??
    firstMessageTitle;
  const lastUpdatedAtMs =
    readTimestampMs(row.recency_at_ms) ??
    readTimestampMs(row.updated_at_ms) ??
    readTimestampMs(row.created_at_ms) ??
    fileStats?.mtimeMs ??
    0;

  return {
    source: "codex",
    id: row.id,
    filePath,
    project,
    directoryName,
    workspacePath,
    title,
    firstMessageTitle,
    lastUpdatedAt: new Date(lastUpdatedAtMs).toISOString(),
    lastUpdatedAtMs,
    messages,
  };
}

function parseCodexRolloutLine(line: string, lineNumber: number): TranscriptMessage | null {
  if (!line.trim()) {
    return null;
  }

  let raw: CodexRolloutLine;

  try {
    raw = JSON.parse(line) as CodexRolloutLine;
  } catch {
    return null;
  }

  if (raw.type !== "event_msg" || !raw.payload || typeof raw.payload !== "object") {
    return null;
  }

  const payload = raw.payload as CodexEventPayload;
  const role = readCodexRole(payload.type);

  if (!role || typeof payload.message !== "string") {
    return null;
  }

  const text = cleanCodexMessageText(payload.message);

  if (!text) {
    return null;
  }

  return {
    role,
    text,
    line: lineNumber,
    timestamp: typeof raw.timestamp === "string" ? raw.timestamp : null,
  };
}

function readCodexRole(type: unknown): TranscriptMessage["role"] | null {
  if (type === "user_message") {
    return "user";
  }

  if (type === "agent_message") {
    return "assistant";
  }

  return null;
}

function cleanCodexMessageText(text: string) {
  return text.trim();
}

function readNonEmptyString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readTimestampMs(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function buildTitle(messages: TranscriptMessage[]) {
  const firstUserMessage =
    messages.find((message) => message.role === "user")?.text ?? messages[0]?.text ?? "";
  const title = firstUserMessage.replace(/\s+/g, " ").trim();

  if (!title) {
    return "Untitled chat";
  }

  return title.length > 80 ? `${title.slice(0, 77)}...` : title;
}
