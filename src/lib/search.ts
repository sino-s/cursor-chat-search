import type {
  Transcript,
  TranscriptMessage,
  TranscriptReader,
  TranscriptScan,
} from "./transcripts";
import { iterateCachedTranscripts } from "./transcript-cache";

export type SearchMatch = {
  role: TranscriptMessage["role"];
  line: number;
  timestamp: string | null;
  snippet: string;
};

export type SearchResult = {
  source: Transcript["source"];
  id: string;
  title: string;
  firstMessageTitle: string;
  project: string;
  directoryName: string;
  workspacePath: string | null;
  filePath: string;
  matchCount: number;
  matches: SearchMatch[];
};

export type SearchResponse = {
  query: string;
  target: string;
  searchedTranscripts: number;
  filteredTranscripts: number;
  totalMatches: number;
  results: SearchResult[];
};

export type SearchOptions = {
  target?: string;
  limit?: number;
  full?: boolean;
};

const DEFAULT_RESULT_LIMIT = 50;
const DEFAULT_SNIPPET_LIMIT = 3;
const SNIPPET_RADIUS = 90;

export async function searchTranscripts(
  query: string,
  options: SearchOptions = {},
): Promise<SearchResponse> {
  const normalizedQuery = normalizeSearchText(query);
  const normalizedTarget = normalizeSearchText(options.target ?? "");
  const limit = normalizeLimit(options.limit, DEFAULT_RESULT_LIMIT);
  const selected = new Map<string, SelectedSearchResult>();
  let searchedTranscripts = 0;
  let filteredTranscripts = 0;

  for await (const { scan, directoryName, messages } of iterateCachedTranscripts(normalizedQuery)) {
    searchedTranscripts += 1;
    const isTargetMatch =
      !normalizedTarget || matchesTargetFilter({ ...scan, directoryName }, normalizedTarget);

    if (!isTargetMatch) {
      continue;
    }

    filteredTranscripts += 1;
    const matches: SearchMatch[] = [];
    let matchCount = 0;
    const snippetLimit = options.full ? Number.POSITIVE_INFINITY : DEFAULT_SNIPPET_LIMIT;
    for (const message of messages) {
      if (!normalizedQuery) {
        break;
      }

      const indexes = findAllIndexes(message.text, normalizedQuery);

      if (indexes.length === 0) {
        continue;
      }

      matchCount += indexes.length;

      if (matches.length < snippetLimit) {
        matches.push({
          role: message.role,
          line: message.line,
          timestamp: message.timestamp,
          snippet: options.full
            ? message.text
            : buildSnippet(message.text, indexes[0], normalizedQuery.length),
        });
      }
    }

    const result =
      normalizedQuery && matchCount > 0
        ? createSearchResult(scan, matchCount, matches)
        : null;
    const key = `${scan.id}\0${scan.firstMessageTitle}`;
    const existing = selected.get(key);

    if (!existing || prefersTranscript(scan, existing.scan)) {
      selected.set(key, { scan, result });
    }
  }

  const matchedResults = [...selected.values()]
    .map((candidate) => candidate.result)
    .filter((result): result is SearchResult => result !== null)
    .sort((a, b) => b.matchCount - a.matchCount || a.title.localeCompare(b.title));

  return {
    query: normalizedQuery,
    target: normalizedTarget,
    searchedTranscripts,
    filteredTranscripts,
    totalMatches: matchedResults.reduce((total, result) => total + result.matchCount, 0),
    results: matchedResults.slice(0, limit),
  };
}

function createSearchResult(
  transcript: TranscriptScan,
  matchCount: number,
  matches: SearchMatch[],
): SearchResult {
  return {
    source: transcript.source,
    id: transcript.id,
    title: transcript.title,
    firstMessageTitle: transcript.firstMessageTitle,
    project: transcript.project,
    directoryName: transcript.directoryName,
    workspacePath: transcript.workspacePath,
    filePath: transcript.filePath,
    matchCount,
    matches,
  };
}

type TranscriptTarget = Pick<
  Transcript | TranscriptReader | TranscriptScan,
  "source" | "project" | "directoryName" | "workspacePath"
>;

type SelectedSearchResult = {
  scan: TranscriptScan;
  result: SearchResult | null;
};

export function matchesTargetFilter(transcript: TranscriptTarget, filter: string) {
  return [
    transcript.source,
    transcript.project,
    transcript.directoryName,
    transcript.workspacePath ?? "",
  ].some((value) => value.toLocaleLowerCase().includes(filter));
}

function prefersTranscript(candidate: TranscriptScan, existing: TranscriptScan) {
  return (
    candidate.source === "cli" &&
    (existing.source === "project" || candidate.lastUpdatedAtMs > existing.lastUpdatedAtMs)
  );
}

function findAllIndexes(text: string, query: string) {
  const normalizedText = text.toLocaleLowerCase();
  const indexes: number[] = [];
  let position = normalizedText.indexOf(query);

  while (position !== -1) {
    indexes.push(position);
    position = normalizedText.indexOf(query, position + query.length);
  }

  return indexes;
}

function buildSnippet(text: string, index: number, queryLength: number) {
  const normalizedText = text.replace(/\s+/g, " ").trim();
  const adjustedIndex = Math.max(0, Math.min(index, normalizedText.length));
  const start = Math.max(0, adjustedIndex - SNIPPET_RADIUS);
  const end = Math.min(normalizedText.length, adjustedIndex + queryLength + SNIPPET_RADIUS);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < normalizedText.length ? "..." : "";

  return `${prefix}${normalizedText.slice(start, end)}${suffix}`;
}

export function normalizeSearchText(query: string) {
  return query.trim().toLocaleLowerCase();
}

function normalizeLimit(limit: number | undefined, defaultLimit: number) {
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit <= 0) {
    return defaultLimit;
  }

  return limit;
}
