import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { getCursorCliChatsDir } from "./paths";
import type { TranscriptMessage, TranscriptReader, TranscriptRole } from "./transcripts";
import { readFileRevision, type TranscriptReference } from "./transcript-reference";

type CliChatMeta = {
  title?: unknown;
  createdAtMs?: unknown;
  updatedAtMs?: unknown;
};

type CliBlobRow = {
  id?: unknown;
  data?: unknown;
};

type CliMessageBlob = {
  role?: unknown;
  content?: unknown;
};

type CliMessagesResult = {
  messages: TranscriptMessage[];
  workspacePath: string | null;
};

const execFileAsync = promisify(execFile);
const SQLITE_OUTPUT_MAX_BUFFER = 50 * 1024 * 1024;

export async function* iterateCliTranscriptReferences(
  chatsDir = getCursorCliChatsDir(),
): AsyncGenerator<TranscriptReference> {
  const chatDirs = await findCliChatDirs(chatsDir);

  for (const chatDir of chatDirs) {
    const dbPath = path.join(chatDir, "store.db");
    const revisions = await Promise.all([
      readFileRevision(dbPath),
      readFileRevision(`${dbPath}-wal`),
      readFileRevision(`${dbPath}-journal`),
      readFileRevision(path.join(chatDir, "meta.json")),
    ]);

    if (!revisions[0]) {
      continue;
    }

    yield {
      key: JSON.stringify(["cli", chatsDir, chatDir]),
      revision: JSON.stringify(revisions),
      loadReader: () => readCliTranscriptReader(chatDir, chatsDir),
    };
  }
}

async function findCliChatDirs(chatsDir: string) {
  const chatDirs: string[] = [];
  let workspaceEntries;

  try {
    workspaceEntries = await readdir(chatsDir, { withFileTypes: true });
  } catch {
    return chatDirs;
  }

  for (const workspaceEntry of workspaceEntries) {
    if (!workspaceEntry.isDirectory()) {
      continue;
    }

    const workspaceDir = path.join(chatsDir, workspaceEntry.name);
    let chatEntries;

    try {
      chatEntries = await readdir(workspaceDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const chatEntry of chatEntries) {
      if (chatEntry.isDirectory()) {
        chatDirs.push(path.join(workspaceDir, chatEntry.name));
      }
    }
  }

  return chatDirs;
}

async function readCliTranscriptReader(
  chatDir: string,
  chatsDir: string,
): Promise<TranscriptReader | null> {
  const metaPath = path.join(chatDir, "meta.json");
  const dbPath = path.join(chatDir, "store.db");
  const [meta, messagesResult, dbStats] = await Promise.all([
    readCliMeta(metaPath),
    readCliMessages(dbPath),
    stat(dbPath).catch(() => null),
  ]);
  const { messages, workspacePath } = messagesResult;

  if (messages.length === 0) {
    return null;
  }

  const relativePath = path.relative(chatsDir, chatDir);
  const [project = "unknown", id = path.basename(chatDir)] = relativePath.split(path.sep);
  const firstMessageTitle = buildTitle(messages);
  const title =
    typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : firstMessageTitle;
  const directoryName = workspacePath ? path.basename(workspacePath) : title;
  const lastUpdatedAtMs =
    readTimestampMs(meta.updatedAtMs) ?? readTimestampMs(meta.createdAtMs) ?? dbStats?.mtimeMs ?? 0;

  return {
    source: "cli",
    id,
    filePath: dbPath,
    project,
    directoryName,
    workspacePath,
    title,
    lastUpdatedAt: new Date(lastUpdatedAtMs).toISOString(),
    lastUpdatedAtMs,
    readMessages: async function* () {
      yield* messages;
    },
  };
}

async function readCliMeta(metaPath: string): Promise<CliChatMeta> {
  try {
    return JSON.parse(await readFile(metaPath, "utf8")) as CliChatMeta;
  } catch {
    return {};
  }
}

async function readCliMessages(dbPath: string): Promise<CliMessagesResult> {
  try {
    const { stdout } = await execFileAsync(
      "sqlite3",
      [
        "-json",
        "-readonly",
        dbPath,
        [
          "PRAGMA query_only = ON;",
          "SELECT id, CAST(data AS TEXT) AS data",
          "FROM blobs",
          "WHERE json_valid(CAST(data AS TEXT))",
          "AND json_extract(CAST(data AS TEXT), '$.role') IN ('user', 'assistant')",
          "ORDER BY rowid;",
        ].join(" "),
      ],
      { maxBuffer: SQLITE_OUTPUT_MAX_BUFFER },
    );
    const rows = JSON.parse(String(stdout || "[]")) as CliBlobRow[];
    let workspacePath: string | null = null;
    const messages: TranscriptMessage[] = [];

    rows.forEach((row, index) => {
      const parsed = parseCliBlobRow(row, index + 1);

      if (parsed.workspacePath && !workspacePath) {
        workspacePath = parsed.workspacePath;
      }

      if (parsed.message) {
        messages.push(parsed.message);
      }
    });

    return { messages, workspacePath };
  } catch {
    return { messages: [], workspacePath: null };
  }
}

function parseCliBlobRow(
  row: CliBlobRow,
  lineNumber: number,
): { message: TranscriptMessage | null; workspacePath: string | null } {
  if (typeof row.data !== "string") {
    return { message: null, workspacePath: null };
  }

  let raw: CliMessageBlob;

  try {
    raw = JSON.parse(row.data) as CliMessageBlob;
  } catch {
    return { message: null, workspacePath: null };
  }

  if (!isSearchableRole(raw.role)) {
    return { message: null, workspacePath: null };
  }

  const extractedText = extractText(raw.content).trim();
  const workspacePath = extractWorkspacePath(extractedText);
  const text = cleanCliMessageText(extractedText);

  if (!text) {
    return { message: null, workspacePath };
  }

  return {
    message: {
      role: raw.role,
      text,
      line: lineNumber,
      timestamp: null,
    },
    workspacePath,
  };
}

function extractWorkspacePath(text: string) {
  const workspacePath = text.match(/^Workspace Path:\s*(.+)$/m)?.[1]?.trim();

  return workspacePath && path.isAbsolute(workspacePath) ? workspacePath : null;
}

function cleanCliMessageText(text: string) {
  const userQueries = [...text.matchAll(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/g)]
    .map((match) => match[1]?.trim())
    .filter((match): match is string => Boolean(match));

  if (userQueries.length > 0) {
    return userQueries.join("\n\n");
  }

  return cleanMessageText(text)
    .replace(/<user_info>\s*[\s\S]*?<\/user_info>/g, "")
    .replace(/<git_status>\s*[\s\S]*?<\/git_status>/g, "")
    .replace(/<agent_transcripts>\s*[\s\S]*?<\/agent_transcripts>/g, "")
    .replace(/<agent_skills>\s*[\s\S]*?<\/agent_skills>/g, "")
    .replace(/<rules>\s*[\s\S]*?<\/rules>/g, "")
    .trim();
}

function readTimestampMs(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isSearchableRole(role: unknown): role is TranscriptRole {
  return typeof role === "string" && (role === "user" || role === "assistant");
}

function extractText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(extractText).filter(Boolean).join("\n");
  }

  if (!value || typeof value !== "object") {
    return "";
  }

  const record = value as Record<string, unknown>;

  if (typeof record.text === "string") {
    return record.text;
  }

  if (typeof record.content === "string") {
    return record.content;
  }

  if (Array.isArray(record.content)) {
    return record.content.map(extractText).filter(Boolean).join("\n");
  }

  return "";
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

function cleanMessageText(text: string) {
  return text
    .replace(/<timestamp>\s*[\s\S]*?<\/timestamp>/g, "")
    .replace(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/g, "$1")
    .trim();
}
