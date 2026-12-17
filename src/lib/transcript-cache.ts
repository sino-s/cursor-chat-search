import { createHash } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  getCodexStateDbPath,
  getCursorCliChatsDir,
  getCursorGlobalStateDbPath,
  getCursorProjectsDir,
  getOpenCodeDbPath,
  getWorkspaceStorageDir,
} from "./paths";
import type { TranscriptReference } from "./transcript-reference";
import {
  iterateTranscriptReferences,
  scanTranscriptReader,
  type TranscriptMessage,
  type TranscriptScan,
} from "./transcripts";

type CachedTranscript = {
  scan: TranscriptScan;
  directoryName: string;
  messages: TranscriptMessage[];
};

type CacheEntry = Omit<CachedTranscript, "scan"> & { scan: TranscriptScan | null };

// Change this when the cached schema or transcript parsing rules change.
const CACHE_VERSION = 1;

async function openCache() {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const cacheDir = process.env.CURSOR_CHAT_SEARCH_CACHE_DIR ??
      path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "cursor-chat-search");
    const scope = createHash("sha256").update(JSON.stringify([
      path.resolve(getCursorProjectsDir()),
      path.resolve(getCursorCliChatsDir()),
      path.resolve(getWorkspaceStorageDir()),
      path.resolve(getCursorGlobalStateDbPath()),
      path.resolve(getCodexStateDbPath()),
      path.resolve(getOpenCodeDbPath()),
      Intl.DateTimeFormat().resolvedOptions().locale,
    ])).digest("hex").slice(0, 24);

    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const cachePath = path.join(cacheDir, `v${CACHE_VERSION}-${scope}.sqlite`);
    closeSync(openSync(cachePath, "a", 0o600));
    chmodSync(cachePath, 0o600);
    const db = new DatabaseSync(cachePath);
    try {
      db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS transcripts (
          key TEXT PRIMARY KEY,
          revision TEXT NOT NULL,
          scan TEXT NOT NULL,
          directory_name TEXT NOT NULL,
          messages TEXT NOT NULL,
          search_text TEXT NOT NULL
        );
      `);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } catch {
    // Searching remains available when the optional local cache cannot be opened.
    return null;
  }
}

async function loadTranscript(reference: TranscriptReference): Promise<CacheEntry | null> {
  const reader = await reference.loadReader();
  if (!reader) {
    return null;
  }

  const messages: TranscriptMessage[] = [];
  const scan = await scanTranscriptReader(reader, (message) => messages.push(message));
  return { scan, directoryName: reader.directoryName, messages };
}

function readCachedTranscript(
  db: DatabaseSync,
  reference: TranscriptReference,
  needle: string | null,
): CacheEntry | null {
  const row = db.prepare(`
    SELECT scan, directory_name,
      CASE WHEN ? IS NULL OR (? <> '' AND instr(search_text, ?) > 0) THEN messages END AS messages
    FROM transcripts
    WHERE key = ? AND revision = ?
  `).get(needle, needle, needle, reference.key, reference.revision);

  if (!row) {
    return null;
  }

  return {
    scan: JSON.parse(String(row.scan)) as TranscriptScan | null,
    directoryName: String(row.directory_name),
    messages: row.messages === null ? [] : JSON.parse(String(row.messages)) as TranscriptMessage[],
  };
}

function storeTranscript(db: DatabaseSync, reference: TranscriptReference, transcript: CacheEntry) {
  // JSON-encoding preserves NULs, quotes and even unpaired UTF-16 surrogates.
  // A substring hit is only a candidate. Actual counts are calculated by search.ts.
  const searchText = transcript.messages.map((message) => JSON.stringify(message.text.toLocaleLowerCase())).join("\n");
  db.prepare(`
    INSERT INTO transcripts (key, revision, scan, directory_name, messages, search_text)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      revision = excluded.revision,
      scan = excluded.scan,
      directory_name = excluded.directory_name,
      messages = excluded.messages,
      search_text = excluded.search_text
  `).run(
    reference.key,
    reference.revision,
    JSON.stringify(transcript.scan),
    transcript.directoryName,
    JSON.stringify(transcript.messages),
    searchText,
  );
}

export async function* iterateCachedTranscripts(query: string): AsyncGenerator<CachedTranscript> {
  const db = await openCache();
  // A lone surrogate can match half of an astral character in JavaScript.
  // In that case let the normal substring matcher inspect all messages.
  const needle = query.isWellFormed() ? JSON.stringify(query).slice(1, -1) : null;
  const seen = new Set<string>();

  try {
    for await (const reference of iterateTranscriptReferences()) {
      seen.add(reference.key);
      let transcript: CacheEntry | null = null;
      try {
        transcript = db ? readCachedTranscript(db, reference, needle) : null;
      } catch {
        // A damaged cache entry can be rebuilt from its source.
      }

      if (!transcript) {
        transcript = await loadTranscript(reference);
        if (!transcript) {
          continue;
        }
        try {
          if (db) {
            storeTranscript(db, reference, transcript);
          }
        } catch {
          // A failed cache write does not prevent returning the search result.
        }
      }

      if (transcript.scan) {
        yield { ...transcript, scan: transcript.scan };
      }
    }

    if (db) {
      try {
        const remove = db.prepare("DELETE FROM transcripts WHERE key = ?");
        for (const row of db.prepare("SELECT key FROM transcripts").all()) {
          if (!seen.has(String(row.key))) {
            remove.run(row.key);
          }
        }
      } catch {
        // Cleanup can be retried by the next search.
      }
    }
  } finally {
    db?.close();
  }
}
