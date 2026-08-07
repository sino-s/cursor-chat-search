import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { readCodexTranscripts } from "./codex-transcripts";
import { readCliTranscripts } from "./cli-transcripts";
import { readComposerTitleMap } from "./composer-headers";
import { getCursorProjectsDir } from "./paths";
import { readWorkspaceProjectMap, type WorkspaceMetadata } from "./workspaces";

export type TranscriptSource = "project" | "cli" | "codex";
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

type RawTranscriptLine = {
  role?: unknown;
  message?: unknown;
};

const SEARCHABLE_ROLES = new Set<TranscriptRole>(["user", "assistant"]);

export async function readTranscripts(projectsDir = getCursorProjectsDir()): Promise<Transcript[]> {
  const [desktopTranscripts, cliTranscripts, codexTranscripts] = await Promise.all([
    readDesktopTranscripts(projectsDir),
    readCliTranscripts(),
    readCodexTranscripts(),
  ]);

  return dedupeTranscripts([...desktopTranscripts, ...cliTranscripts, ...codexTranscripts])
    .sort(
      (a, b) =>
        b.lastUpdatedAtMs - a.lastUpdatedAtMs ||
        a.source.localeCompare(b.source) ||
        a.project.localeCompare(b.project) ||
        a.title.localeCompare(b.title),
    );
}

export async function readTranscriptById(
  project: string,
  id: string,
  source?: TranscriptSource,
) {
  const transcripts = await readTranscripts();

  return (
    transcripts.find(
      (transcript) =>
        transcript.project === project &&
        transcript.id === id &&
        (!source || transcript.source === source),
    ) ??
    null
  );
}

async function readDesktopTranscripts(projectsDir: string) {
  const files = await findTranscriptFiles(projectsDir);
  const [workspaceByProject, composerTitleById] = await Promise.all([
    readWorkspaceProjectMap(),
    readComposerTitleMap(),
  ]);
  const transcripts = await Promise.all(
    files.map((filePath) =>
      readTranscriptFile(filePath, projectsDir, workspaceByProject, composerTitleById),
    ),
  );

  return transcripts.filter((transcript): transcript is Transcript => transcript !== null);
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

async function readTranscriptFile(
  filePath: string,
  projectsDir: string,
  workspaceByProject: Map<string, WorkspaceMetadata>,
  composerTitleById: Map<string, string>,
): Promise<Transcript | null> {
  let content;
  let fileStats;

  try {
    [content, fileStats] = await Promise.all([readFile(filePath, "utf8"), stat(filePath)]);
  } catch {
    return null;
  }

  const messages = content
    .split(/\r?\n/)
    .map((line, index) => parseTranscriptLine(line, index + 1))
    .filter((message): message is TranscriptMessage => message !== null);

  if (messages.length === 0) {
    return null;
  }

  const relativePath = path.relative(projectsDir, filePath);
  const [project = "unknown"] = relativePath.split(path.sep);
  const workspace = workspaceByProject.get(project);
  const id = path.basename(filePath, ".jsonl");
  const firstMessageTitle = buildTitle(messages);

  return {
    source: "project",
    id,
    filePath,
    project,
    directoryName: workspace?.directoryName ?? project,
    workspacePath: workspace?.workspacePath ?? null,
    title: composerTitleById.get(id) ?? firstMessageTitle,
    firstMessageTitle,
    lastUpdatedAt: fileStats.mtime.toISOString(),
    lastUpdatedAtMs: fileStats.mtimeMs,
    messages,
  };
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
  const title = firstUserMessage.replace(/\s+/g, " ").trim();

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
