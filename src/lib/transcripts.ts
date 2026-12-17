import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

import { iterateCliTranscriptReferences } from "./cli-transcripts";
import { iterateCodexTranscriptReferences } from "./codex-transcripts";
import { iterateOpenCodeTranscriptReferences } from "./opencode-transcripts";
import { readComposerTitleMap } from "./composer-headers";
import { getCursorProjectsDir } from "./paths";
import { readWorkspaceProjectMap, type WorkspaceMetadata } from "./workspaces";
import { referenceForReader, type TranscriptReference } from "./transcript-reference";

export type TranscriptSource = "project" | "cli" | "codex" | "opencode";
export type TranscriptRole = "user" | "assistant";

export type TranscriptMessage = {
  role: TranscriptRole;
  text: string;
  line: number;
  timestamp: string | null;
};

export type Transcript = {
  source: TranscriptSource;
  id: string;
  filePath: string;
  project: string;
  directoryName: string;
  workspacePath: string | null;
  title: string;
  firstMessageTitle: string;
  lastUpdatedAt: string;
  lastUpdatedAtMs: number;
  messages: TranscriptMessage[];
};

export type TranscriptReader = {
  source: TranscriptSource;
  id: string;
  filePath: string;
  project: string;
  directoryName: string;
  workspacePath: string | null;
  title: string | null;
  lastUpdatedAt: string;
  lastUpdatedAtMs: number;
  readMessages: () => AsyncIterable<TranscriptMessage>;
};

export type TranscriptScan = Omit<Transcript, "messages"> & {
  messageCount: number;
  firstLine: number | null;
  lastLine: number | null;
};

type RawTranscriptLine = {
  role?: unknown;
  message?: unknown;
};

const SEARCHABLE_ROLES = new Set<TranscriptRole>(["user", "assistant"]);

export async function* iterateTranscriptReaders(
  projectsDir = getCursorProjectsDir(),
): AsyncGenerator<TranscriptReader> {
  for await (const reference of iterateTranscriptReferences(projectsDir)) {
    const reader = await reference.loadReader();
    if (reader) {
      yield reader;
    }
  }
}

export async function* iterateTranscriptReferences(
  projectsDir = getCursorProjectsDir(),
): AsyncGenerator<TranscriptReference> {
  yield* iterateDesktopTranscriptReferences(projectsDir);
  yield* iterateCliTranscriptReferences();
  yield* iterateCodexTranscriptReferences();
  yield* iterateOpenCodeTranscriptReferences();
}

export async function readTranscripts(projectsDir = getCursorProjectsDir()): Promise<Transcript[]> {
  const transcripts: Transcript[] = [];

  for await (const reader of iterateTranscriptReaders(projectsDir)) {
    const transcript = await readTranscriptReader(reader);

    if (transcript) {
      transcripts.push(transcript);
    }
  }

  return sortTranscripts(dedupeTranscripts(transcripts));
}

export async function readTranscriptById(
  project: string,
  id: string,
  source?: TranscriptSource,
) {
  const matches: Transcript[] = [];

  for await (const reader of iterateTranscriptReaders()) {
    if (
      reader.project !== project ||
      reader.id !== id ||
      (source !== undefined && reader.source !== source)
    ) {
      continue;
    }

    const transcript = await readTranscriptReader(reader);

    if (transcript) {
      matches.push(transcript);
    }
  }

  return sortTranscripts(dedupeTranscripts(matches))[0] ?? null;
}

export async function readTranscriptsById(id: string) {
  const matches: Transcript[] = [];

  for await (const reader of iterateTranscriptReaders()) {
    if (reader.id !== id) {
      continue;
    }

    const transcript = await readTranscriptReader(reader);

    if (transcript) {
      matches.push(transcript);
    }
  }

  return sortTranscripts(dedupeTranscripts(matches));
}

async function* iterateDesktopTranscriptReferences(
  projectsDir: string,
): AsyncGenerator<TranscriptReference> {
  const files = await findTranscriptFiles(projectsDir);
  const [workspaceByProject, composerTitleById] = await Promise.all([
    readWorkspaceProjectMap(),
    readComposerTitleMap(),
  ]);

  for (const filePath of files) {
    const reference = await createDesktopTranscriptReference(
      filePath,
      projectsDir,
      workspaceByProject,
      composerTitleById,
    );

    if (reference) {
      yield reference;
    }
  }
}

async function findTranscriptFiles(projectsDir: string) {
  const files: string[] = [];

  async function walk(currentDir: string) {
    let entries;

    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === "subagents") {
          continue;
        }

        await walk(entryPath);
        continue;
      }

      if (
        entry.isFile() &&
        entry.name.endsWith(".jsonl") &&
        entryPath.includes(`${path.sep}agent-transcripts${path.sep}`)
      ) {
        files.push(entryPath);
      }
    }
  }

  await walk(projectsDir);
  return files;
}

async function createDesktopTranscriptReference(
  filePath: string,
  projectsDir: string,
  workspaceByProject: Map<string, WorkspaceMetadata>,
  composerTitleById: Map<string, string>,
): Promise<TranscriptReference | null> {
  let fileStats;

  try {
    fileStats = await stat(filePath);
  } catch {
    return null;
  }

  const relativePath = path.relative(projectsDir, filePath);
  const [project = "unknown"] = relativePath.split(path.sep);
  const workspace = workspaceByProject.get(project);
  const id = path.basename(filePath, ".jsonl");

  return referenceForReader({
    source: "project",
    id,
    filePath,
    project,
    directoryName: workspace?.directoryName ?? project,
    workspacePath: workspace?.workspacePath ?? null,
    title: composerTitleById.get(id) ?? null,
    lastUpdatedAt: fileStats.mtime.toISOString(),
    lastUpdatedAtMs: fileStats.mtimeMs,
    readMessages: () => readDesktopMessages(filePath),
  }, fileStats);
}

async function* readDesktopMessages(filePath: string): AsyncGenerator<TranscriptMessage> {
  const input = createReadStream(filePath, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });

  try {
    let lineNumber = 0;

    for await (const line of lines) {
      lineNumber += 1;
      const message = parseTranscriptLine(line, lineNumber);

      if (message) {
        yield message;
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

export async function scanTranscriptReader(
  reader: TranscriptReader,
  onMessage?: (message: TranscriptMessage) => void,
): Promise<TranscriptScan | null> {
  let firstMessage: TranscriptMessage | null = null;
  let firstUserMessage: TranscriptMessage | null = null;
  let messageCount = 0;
  let firstLine: number | null = null;
  let lastLine: number | null = null;

  for await (const message of reader.readMessages()) {
    firstMessage ??= message;
    firstUserMessage ??= message.role === "user" ? message : null;
    messageCount += 1;
    firstLine ??= message.line;
    lastLine = message.line;
    onMessage?.(message);
  }

  if (!firstMessage) {
    return null;
  }

  const firstMessageTitle = buildTitleFromText(firstUserMessage?.text ?? firstMessage.text);

  return {
    source: reader.source,
    id: reader.id,
    filePath: reader.filePath,
    project: reader.project,
    directoryName: reader.directoryName || reader.title || firstMessageTitle,
    workspacePath: reader.workspacePath,
    title: reader.title ?? firstMessageTitle,
    firstMessageTitle,
    lastUpdatedAt: reader.lastUpdatedAt,
    lastUpdatedAtMs: reader.lastUpdatedAtMs,
    messageCount,
    firstLine,
    lastLine,
  };
}

export async function hasTranscriptMessages(reader: TranscriptReader) {
  for await (const _message of reader.readMessages()) {
    return true;
  }

  return false;
}

export async function readTranscriptReader(reader: TranscriptReader): Promise<Transcript | null> {
  const messages: TranscriptMessage[] = [];
  const scan = await scanTranscriptReader(reader, (message) => {
    messages.push(message);
  });

  return scan ? { ...scan, messages } : null;
}

function parseTranscriptLine(line: string, lineNumber: number) {
  if (!line.trim()) {
    return null;
  }

  let raw: RawTranscriptLine;

  try {
    raw = JSON.parse(line) as RawTranscriptLine;
  } catch {
    return null;
  }

  if (!isSearchableRole(raw.role)) {
    return null;
  }

  const extractedText = extractText(raw.message).trim();
  const timestamp = extractTimestamp(extractedText);
  const text = cleanMessageText(extractedText);

  if (!text) {
    return null;
  }

  return {
    role: raw.role,
    text,
    line: lineNumber,
    timestamp,
  };
}

export function isSearchableRole(role: unknown): role is TranscriptRole {
  return typeof role === "string" && SEARCHABLE_ROLES.has(role as TranscriptRole);
}

export function extractText(value: unknown): string {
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

export function buildTitle(messages: TranscriptMessage[]) {
  const firstUserMessage =
    messages.find((message) => message.role === "user")?.text ?? messages[0]?.text ?? "";

  return buildTitleFromText(firstUserMessage);
}

export function buildTitleFromText(text: string) {
  const title = text.replace(/\s+/g, " ").trim();

  if (!title) {
    return "Untitled chat";
  }

  return title.length > 80 ? `${title.slice(0, 77)}...` : title;
}

function extractTimestamp(text: string) {
  return text.match(/<timestamp>\s*([\s\S]*?)\s*<\/timestamp>/)?.[1]?.trim() ?? null;
}

export function cleanMessageText(text: string) {
  return text
    .replace(/<timestamp>\s*[\s\S]*?\s*<\/timestamp>/g, "")
    .replace(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/g, "$1")
    .trim();
}

export async function pathExists(filePath: string) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function dedupeTranscripts(transcripts: Transcript[]) {
  const byId = new Map<string, Transcript>();

  for (const transcript of transcripts) {
    const dedupeKey = `${transcript.id}\0${transcript.firstMessageTitle}`;
    const existing = byId.get(dedupeKey);

    if (
      !existing ||
      (transcript.source === "cli" &&
        (existing.source === "project" || transcript.lastUpdatedAtMs > existing.lastUpdatedAtMs))
    ) {
      byId.set(dedupeKey, transcript);
    }
  }

  return [...byId.values()];
}

function sortTranscripts(transcripts: Transcript[]) {
  return transcripts.sort(
    (a, b) =>
      b.lastUpdatedAtMs - a.lastUpdatedAtMs ||
      a.source.localeCompare(b.source) ||
      a.project.localeCompare(b.project) ||
      a.title.localeCompare(b.title),
  );
}
