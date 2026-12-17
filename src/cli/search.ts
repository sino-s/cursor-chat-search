#!/usr/bin/env node

import { matchesTargetFilter, normalizeSearchText, searchTranscripts } from "../lib/search";
import { iterateCachedTranscripts } from "../lib/transcript-cache";
import {
  readTranscriptById,
  readTranscriptsById,
  type Transcript,
  type TranscriptScan,
  type TranscriptSource,
} from "../lib/transcripts";

type Command = "search" | "sessions" | "detail";

type CliOptions = {
  command: Command;
  positional: string[];
  json: boolean;
  full: boolean;
  limit?: number;
  target: string;
};

type SessionSummary = {
  source: TranscriptSource;
  id: string;
  title: string;
  firstMessageTitle: string;
  project: string;
  directoryName: string;
  workspacePath: string | null;
  filePath: string;
  lastUpdatedAt: string | null;
  messageCount: number;
};

const USAGE = `Usage:
  cursor-chat-search search <query> [--target <workspace>] [--limit <number>] [--full] [--json]
  cursor-chat-search sessions [--target <workspace>] [--limit <number>] [--json]
  cursor-chat-search detail <source/project/id|project/id|id> [lineNum] [--full] [--json]

Examples:
  cursor-chat-search search "Next.js error" --target cursor-chat-search --limit 10
  cursor-chat-search search "MCP" --target cursor-chat-search --full --limit 5
  cursor-chat-search sessions --target cursor-chat-search --json
  cursor-chat-search detail project/cursor-chat-search/abc123 --full
  cursor-chat-search detail cli/workspace-hash/chat-id 42
  cursor-chat-search detail codex/cursor-chat-search/019f... --full
  cursor-chat-search detail opencode/cursor-chat-search/ses_... --full`;

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.command === "search") {
    await runSearch(options);
    return;
  }

  if (options.command === "sessions") {
    await runSessions(options);
    return;
  }

  await runDetail(options);
}

async function runSearch(options: CliOptions) {
  const query = options.positional.join(" ").trim();

  if (!query) {
    throw new CliError("search requires a query.", 1);
  }

  const response = await searchTranscripts(query, {
    limit: options.limit,
    target: options.target,
    full: options.full,
  });

  if (options.json) {
    printJson(response);
    return;
  }

  console.log(
    `Found ${response.totalMatches} matches across ${response.results.length} chats ` +
      `(${response.filteredTranscripts}/${response.searchedTranscripts} scanned).`,
  );

  if (response.results.length === 0) {
    return;
  }

  for (const result of response.results) {
    console.log("");
    console.log(`${result.title}`);
    console.log(`  source: ${result.source}`);
    console.log(`  first: ${result.firstMessageTitle}`);
    console.log(
      `  workspace: ${formatWorkspace(result.directoryName, result.workspacePath)} | ` +
        `matches: ${result.matchCount}`,
    );
    console.log(`  id: ${result.source}/${result.project}/${result.id}`);

    for (const match of result.matches) {
      if (options.full) {
        console.log(`  - [${match.role} line ${match.line}]`);
        console.log("");
        console.log(match.snippet);
      } else {
        console.log(`  - [${match.role} line ${match.line}] ${match.snippet}`);
      }
    }

    console.log(`  file: ${result.filePath}`);
  }
}

async function runSessions(options: CliOptions) {
  const normalizedTarget = normalizeSearchText(options.target);
  const selected = new Map<string, TranscriptScan>();

  for await (const { scan, directoryName } of iterateCachedTranscripts("")) {
    const isTargetMatch =
      !normalizedTarget || matchesTargetFilter({ ...scan, directoryName }, normalizedTarget);

    if (!isTargetMatch) {
      continue;
    }

    const key = `${scan.id}\0${scan.firstMessageTitle}`;
    const existing = selected.get(key);

    if (
      !existing ||
      (scan.source === "cli" &&
        (existing.source === "project" || scan.lastUpdatedAtMs > existing.lastUpdatedAtMs))
    ) {
      selected.set(key, scan);
    }
  }

  const filteredTranscripts = [...selected.values()];
  const limitedTranscripts = filteredTranscripts
    .sort(
      (a, b) =>
        b.lastUpdatedAtMs - a.lastUpdatedAtMs ||
        a.project.localeCompare(b.project) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, normalizeLimit(options.limit));
  const sessions = limitedTranscripts.map(toSessionSummary);

  if (options.json) {
    printJson({
      target: normalizedTarget,
      total: filteredTranscripts.length,
      sessions,
    });
    return;
  }

  console.log(`Found ${filteredTranscripts.length} chat sessions.`);

  for (const session of sessions) {
    console.log("");
    console.log(`${session.title}`);
    console.log(`  source: ${session.source}`);
    console.log(`  first: ${session.firstMessageTitle}`);
    console.log(
      `  workspace: ${formatWorkspace(session.directoryName, session.workspacePath)} | ` +
        `messages: ${session.messageCount}`,
    );
    console.log(`  updated: ${session.lastUpdatedAt ?? "unknown"}`);
    console.log(`  id: ${session.source}/${session.project}/${session.id}`);
    console.log(`  file: ${session.filePath}`);
  }
}

async function runDetail(options: CliOptions) {
  const [rawId, rawLineNumber, ...extraArgs] = options.positional;

  if (!rawId) {
    throw new CliError("detail requires an id.", 1);
  }

  if (extraArgs.length > 0) {
    throw new CliError("detail accepts only an id and optional line number.", 1);
  }

  const transcript = await resolveTranscript(rawId);
  const lineNumber = rawLineNumber ? parseLineNumber(rawLineNumber) : null;
  const metadata = toTranscriptDetail(transcript);

  if (lineNumber !== null) {
    const message = transcript.messages.find((candidate) => candidate.line === lineNumber);

    if (!message) {
      throw new CliError(`Message line ${lineNumber} was not found in ${metadata.fullId}.`, 1);
    }

    if (options.json) {
      printJson({
        transcript: metadata,
        message,
      });
      return;
    }

    console.log(`${transcript.title}`);
    console.log(`  source: ${transcript.source}`);
    console.log(`  first: ${transcript.firstMessageTitle}`);
    console.log(`  id: ${metadata.fullId}`);
    console.log(`  updated: ${metadata.lastUpdatedAt ?? "unknown"}`);
    console.log(
      `  [${message.role} line ${message.line}] ${message.timestamp ?? `line ${message.line}`}`,
    );
    console.log("");
    console.log(message.text);
    return;
  }

  if (options.json) {
    printJson({
      transcript: metadata,
      messages: options.full
        ? transcript.messages.map(toMessageFull)
        : transcript.messages.map(toMessagePreview),
    });
    return;
  }

  console.log(`${transcript.title}`);
  console.log(`  source: ${transcript.source}`);
  console.log(`  first: ${transcript.firstMessageTitle}`);
  console.log(`  id: ${metadata.fullId}`);
  console.log(`  workspace: ${formatWorkspace(transcript.directoryName, transcript.workspacePath)}`);
  console.log(`  project: ${transcript.project}`);
  console.log(`  messages: ${transcript.messages.length}`);
  console.log(`  updated: ${metadata.lastUpdatedAt ?? "unknown"}`);
  console.log(`  source lines: ${formatLineRange(metadata.firstLine, metadata.lastLine)}`);
  console.log(`  file: ${transcript.filePath}`);

  for (const message of transcript.messages) {
    console.log("");
    console.log(
      `  [${message.role} line ${message.line}] ${message.timestamp ?? `line ${message.line}`}`,
    );

    if (options.full) {
      console.log("");
      console.log(message.text);
    } else {
      console.log(`  ${buildPreview(message.text)}`);
    }
  }
}

function parseArgs(args: string[]): CliOptions {
  const [rawCommand, ...rest] = args;

  if (rawCommand === "--help" || rawCommand === "-h" || !rawCommand) {
    throw new CliError(USAGE, rawCommand ? 0 : 1, false);
  }

  if (!isCommand(rawCommand)) {
    throw new CliError(`Unknown command: ${rawCommand}\n\n${USAGE}`, 1, false);
  }

  const options: CliOptions = {
    command: rawCommand,
    positional: [],
    json: false,
    full: false,
    target: "",
  };

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];

    if (arg === "--json") {
      options.json = true;
      continue;
    }

    if (arg === "--full") {
      options.full = true;
      continue;
    }

    if (arg === "--target") {
      options.target = readOptionValue(rest, index, "--target");
      index += 1;
      continue;
    }

    if (arg === "--limit") {
      options.limit = parseLimit(readOptionValue(rest, index, "--limit"));
      index += 1;
      continue;
    }

    if (arg.startsWith("--target=")) {
      options.target = arg.slice("--target=".length);
      continue;
    }

    if (arg.startsWith("--limit=")) {
      options.limit = parseLimit(arg.slice("--limit=".length));
      continue;
    }

    if (arg.startsWith("--")) {
      throw new CliError(`Unknown option: ${arg}`, 1);
    }

    options.positional.push(arg);
  }

  return options;
}

function readOptionValue(args: string[], index: number, optionName: string) {
  const value = args[index + 1];

  if (!value || value.startsWith("--")) {
    throw new CliError(`${optionName} requires a value.`, 1);
  }

  return value;
}

function parseLimit(value: string) {
  const limit = Number(value);

  if (!Number.isInteger(limit) || limit <= 0) {
    throw new CliError("--limit must be a positive integer.", 1);
  }

  return limit;
}

function parseLineNumber(value: string) {
  const lineNumber = Number(value);

  if (!Number.isInteger(lineNumber) || lineNumber <= 0) {
    throw new CliError("lineNum must be a positive integer.", 1);
  }

  return lineNumber;
}

function normalizeLimit(limit: number | undefined) {
  return limit ?? Number.POSITIVE_INFINITY;
}

function toSessionSummary(transcript: TranscriptScan): SessionSummary {
  return {
    source: transcript.source,
    id: transcript.id,
    title: transcript.title,
    firstMessageTitle: transcript.firstMessageTitle,
    project: transcript.project,
    directoryName: transcript.directoryName,
    workspacePath: transcript.workspacePath,
    filePath: transcript.filePath,
    lastUpdatedAt: transcript.lastUpdatedAt,
    messageCount: transcript.messageCount,
  };
}

async function resolveTranscript(rawId: string) {
  const [first, second, third, ...rest] = rawId.split("/");

  if (isTranscriptSource(first) && second && third && rest.length === 0) {
    const transcript = await readTranscriptById(second, third, first);

    if (!transcript) {
      throw new CliError(`Transcript not found: ${rawId}`, 1);
    }

    return transcript;
  }

  if (first && second && !third && rest.length === 0) {
    const transcript = await readTranscriptById(first, second, "project");

    if (!transcript) {
      throw new CliError(`Transcript not found: ${rawId}`, 1);
    }

    return transcript;
  }

  if (!first || second || third || rest.length > 0) {
    throw new CliError(`Invalid transcript id: ${rawId}`, 1);
  }

  const matches = await readTranscriptsById(rawId);

  if (matches.length === 0) {
    throw new CliError(`Transcript not found: ${rawId}`, 1);
  }

  if (matches.length > 1) {
    const candidates = matches
      .map((transcript) => `  - ${transcript.source}/${transcript.project}/${transcript.id}`)
      .join("\n");
    throw new CliError(`Transcript id is ambiguous: ${rawId}\n${candidates}`, 1);
  }

  return matches[0];
}

function toTranscriptDetail(transcript: Transcript) {
  const firstLine = transcript.messages[0]?.line ?? null;
  const lastLine = transcript.messages.at(-1)?.line ?? null;

  return {
    source: transcript.source,
    id: transcript.id,
    fullId: `${transcript.source}/${transcript.project}/${transcript.id}`,
    title: transcript.title,
    firstMessageTitle: transcript.firstMessageTitle,
    project: transcript.project,
    directoryName: transcript.directoryName,
    workspacePath: transcript.workspacePath,
    filePath: transcript.filePath,
    lastUpdatedAt: transcript.lastUpdatedAt,
    messageCount: transcript.messages.length,
    firstLine,
    lastLine,
    lineSpan: firstLine !== null && lastLine !== null ? lastLine - firstLine + 1 : 0,
  };
}

function toMessagePreview(message: Transcript["messages"][number]) {
  return {
    role: message.role,
    line: message.line,
    timestamp: message.timestamp,
    preview: buildPreview(message.text),
  };
}

function toMessageFull(message: Transcript["messages"][number]) {
  return {
    role: message.role,
    line: message.line,
    timestamp: message.timestamp,
    text: message.text,
  };
}

function buildPreview(text: string) {
  const normalizedText = text.replace(/\s+/g, " ").trim();

  return normalizedText.length > 140 ? `${normalizedText.slice(0, 137)}...` : normalizedText;
}

function formatLineRange(firstLine: number | null, lastLine: number | null) {
  if (firstLine === null || lastLine === null) {
    return "unknown";
  }

  return `${firstLine}-${lastLine} (${lastLine - firstLine + 1})`;
}

function formatWorkspace(directoryName: string, workspacePath: string | null) {
  return workspacePath ? `${directoryName} (${workspacePath})` : directoryName;
}

function printJson(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

function isCommand(command: string): command is Command {
  return command === "search" || command === "sessions" || command === "detail";
}

function isTranscriptSource(value: string | undefined): value is TranscriptSource {
  return value === "project" || value === "cli" || value === "codex" || value === "opencode";
}

class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
    readonly includeErrorPrefix = true,
  ) {
    super(message);
  }
}

main().catch((error: unknown) => {
  if (error instanceof CliError) {
    const output = error.includeErrorPrefix ? `Error: ${error.message}` : error.message;
    const writer = error.exitCode === 0 ? console.log : console.error;

    writer(output);
    process.exitCode = error.exitCode;
    return;
  }

  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
