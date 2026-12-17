import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

import { getCodexStateDbPath } from "./paths";
import type { TranscriptMessage } from "./transcripts";
import { referenceForReader, type TranscriptReference } from "./transcript-reference";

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

type CodexResponseItemPayload = {
  type?: unknown;
  role?: unknown;
  content?: unknown;
};

type CodexRolloutFormat = "legacy" | "response_item";

const execFileAsync = promisify(execFile);
const SQLITE_OUTPUT_MAX_BUFFER = 50 * 1024 * 1024;

export async function* iterateCodexTranscriptReferences(
  stateDbPath = getCodexStateDbPath(),
): AsyncGenerator<TranscriptReference> {
  const rows = await readCodexThreadRows(stateDbPath);

  for (const row of rows) {
    const reference = await createCodexTranscriptReference(row);

    if (reference) {
      yield reference;
    }
  }
}

async function readCodexThreadRows(stateDbPath: string): Promise<CodexThreadRow[]> {
  try {
    const { stdout } = await execFileAsync(
      "sqlite3",
      [
        "-json",
        "-readonly",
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

async function createCodexTranscriptReference(
  row: CodexThreadRow,
): Promise<TranscriptReference | null> {
  if (typeof row.id !== "string" || typeof row.rollout_path !== "string") {
    return null;
  }

  const filePath = row.rollout_path;
  const fileStats = await stat(filePath).catch(() => null);

  if (!fileStats?.isFile()) {
    return null;
  }

  const workspacePath = typeof row.cwd === "string" && row.cwd.trim() ? row.cwd.trim() : null;
  const directoryName = workspacePath ? path.basename(workspacePath) : "codex";
  const project = directoryName || "codex";
  const title =
    readNonEmptyString(row.title) ??
    readNonEmptyString(row.first_user_message) ??
    null;
  const lastUpdatedAtMs =
    readTimestampMs(row.recency_at_ms) ??
    readTimestampMs(row.updated_at_ms) ??
    readTimestampMs(row.created_at_ms) ??
    fileStats?.mtimeMs ??
    0;

  return referenceForReader({
    source: "codex",
    id: row.id,
    filePath,
    project,
    directoryName,
    workspacePath,
    title,
    lastUpdatedAt: new Date(lastUpdatedAtMs).toISOString(),
    lastUpdatedAtMs,
    readMessages: () => readCodexMessages(filePath),
  }, fileStats);
}

async function* readCodexMessages(filePath: string): AsyncGenerator<TranscriptMessage> {
  const format = await detectCodexRolloutFormat(filePath);
  const input = createReadStream(filePath, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });

  try {
    let lineNumber = 0;

    for await (const line of lines) {
      lineNumber += 1;
      const message = parseCodexRolloutLine(line, lineNumber, format);

      if (message) {
        yield message;
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

async function detectCodexRolloutFormat(filePath: string): Promise<CodexRolloutFormat> {
  const input = createReadStream(filePath, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });

  try {
    for await (const line of lines) {
      if (isLegacyCodexMessage(line)) {
        return "legacy";
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }

  return "response_item";
}

function parseCodexRolloutLine(
  line: string,
  lineNumber: number,
  format: CodexRolloutFormat,
): TranscriptMessage | null {
  if (!line.trim()) {
    return null;
  }

  let raw: CodexRolloutLine;

  try {
    raw = JSON.parse(line) as CodexRolloutLine;
  } catch {
    return null;
  }

  if (!raw.payload || typeof raw.payload !== "object") {
    return null;
  }

  if (format === "legacy") {
    return parseLegacyCodexMessage(raw, lineNumber);
  }

  return parseCodexResponseItem(raw, lineNumber);
}

function parseLegacyCodexMessage(
  raw: CodexRolloutLine,
  lineNumber: number,
): TranscriptMessage | null {
  if (raw.type !== "event_msg") {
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

function parseCodexResponseItem(
  raw: CodexRolloutLine,
  lineNumber: number,
): TranscriptMessage | null {
  if (raw.type !== "response_item") {
    return null;
  }

  const payload = raw.payload as CodexResponseItemPayload;

  if (payload.type !== "message") {
    return null;
  }

  const role = readCodexRole(payload.role);
  const extractedText = extractCodexContentText(payload.content);

  if (!role || !extractedText) {
    return null;
  }

  const text = cleanCodexMessageText(extractedText);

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

function isLegacyCodexMessage(line: string) {
  if (!line.trim()) {
    return false;
  }

  try {
    const raw = JSON.parse(line) as CodexRolloutLine;
    const payload = raw.payload;

    return (
      raw.type === "event_msg" &&
      Boolean(payload) &&
      typeof payload === "object" &&
      (readCodexRole((payload as CodexEventPayload).type) !== null)
    );
  } catch {
    return false;
  }
}

function readCodexRole(type: unknown): TranscriptMessage["role"] | null {
  if (type === "user_message" || type === "user") {
    return "user";
  }

  if (type === "agent_message" || type === "assistant") {
    return "assistant";
  }

  return null;
}

function cleanCodexMessageText(text: string) {
  return text
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, "")
    .replace(/<codex_internal_context\b[^>]*>[\s\S]*?<\/codex_internal_context>/g, "")
    .replace(/<turn_context>[\s\S]*?<\/turn_context>/g, "")
    .replace(/<world_state>[\s\S]*?<\/world_state>/g, "")
    .replace(/<turn_aborted>[\s\S]*?<\/turn_aborted>/g, "")
    .replace(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/g, "$1")
    .trim();
}

function extractCodexContentText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(extractCodexContentText).filter(Boolean).join("\n");
  }

  if (!value || typeof value !== "object") {
    return "";
  }

  const record = value as Record<string, unknown>;

  if (typeof record.text === "string") {
    return record.text;
  }

  if (Array.isArray(record.content)) {
    return extractCodexContentText(record.content);
  }

  return "";
}

function readNonEmptyString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readTimestampMs(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}
