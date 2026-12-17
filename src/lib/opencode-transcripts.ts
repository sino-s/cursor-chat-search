import path from "node:path";

import { getOpenCodeDbPath } from "./paths";
import { readFileRevision, type TranscriptReference } from "./transcript-reference";
import type { TranscriptMessage, TranscriptReader } from "./transcripts";

type SessionTable = "session" | "session_v2";

type OpenCodeSession = {
  id: string;
  directory: string;
  title: string | null;
  time_updated: number;
};

const LEGACY_MESSAGES = `
  SELECT json_extract(m.data, '$.role') AS role, m.time_created,
    (
      SELECT json_group_array(text) FROM (
        SELECT json_extract(p.data, '$.text') AS text
        FROM part p WHERE p.message_id = m.id
          AND json_extract(p.data, '$.type') = 'text'
          AND COALESCE(json_extract(p.data, '$.synthetic'), 0) = 0
          AND COALESCE(json_extract(p.data, '$.ignored'), 0) = 0
        ORDER BY p.id
      )
    ) AS text_parts
  FROM message m WHERE m.session_id = ?
    AND json_extract(m.data, '$.role') IN ('user', 'assistant')
  ORDER BY m.time_created, m.id
`;

const V2_TEXT_PARTS = `(
      SELECT json_group_array(text) FROM (
        SELECT json_extract(p.data, '$.text') AS text
        FROM session_part p WHERE p.session_id = m.session_id AND p.message_id = m.id
          AND p.type = 'text'
        ORDER BY p.ordinal
      )
    )`;

function v2MessagesQuery(hasPartTable: boolean) {
  return `
  SELECT m.type AS role, m.time_created,
    CASE WHEN m.type = 'user' THEN json_extract(m.data, '$.text') END AS user_text,
    ${hasPartTable ? V2_TEXT_PARTS : "'[]'"} AS text_parts,
    (
      SELECT json_group_array(json_extract(item.value, '$.text'))
      FROM json_each(m.data, '$.content') item
      WHERE json_extract(item.value, '$.type') = 'text'
    ) AS inline_parts
  FROM session_message m WHERE m.session_id = ?
    AND m.type IN ('user', 'assistant')
  ORDER BY m.seq
  `;
}

export async function* iterateOpenCodeTranscriptReferences(
  dbPath = getOpenCodeDbPath(),
): AsyncGenerator<TranscriptReference> {
  const revisions = await Promise.all([
    readFileRevision(dbPath),
    readFileRevision(`${dbPath}-wal`),
    readFileRevision(`${dbPath}-journal`),
  ]);
  if (!revisions[0]) {
    return;
  }

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const sessions = new Map<string, { table: SessionTable; session: OpenCodeSession }>();
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name));
    for (const table of ["session", "session_v2"] as const) {
      if (!tables.has(table)) {
        continue;
      }

      for (const row of db.prepare(`SELECT id, directory, title, time_updated FROM ${table}`).all()) {
        const session = row as OpenCodeSession;
        // A migrated session exists in both tables. The v2 record is authoritative.
        sessions.set(session.id, { table, session });
      }
    }
  } finally {
    db.close();
  }

  for (const { table, session } of sessions.values()) {
    const workspacePath = session.directory || null;
    const directoryName = (workspacePath && path.basename(workspacePath)) || "opencode";
    const reader: TranscriptReader = {
      source: "opencode",
      id: session.id,
      filePath: dbPath,
      project: directoryName,
      directoryName,
      workspacePath,
      title: session.title?.trim() || null,
      lastUpdatedAt: new Date(session.time_updated).toISOString(),
      lastUpdatedAtMs: session.time_updated,
      readMessages: () => readOpenCodeMessages(dbPath, table, session.id),
    };

    yield {
      key: JSON.stringify(["opencode", dbPath, session.id]),
      revision: JSON.stringify([revisions, table, session]),
      loadReader: async () => reader,
    };
  }
}

async function* readOpenCodeMessages(
  dbPath: string,
  table: SessionTable,
  sessionId: string,
): AsyncGenerator<TranscriptMessage> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const hasPartTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'session_part' AND type = 'table'").get();
    const query = table === "session" ? LEGACY_MESSAGES : v2MessagesQuery(Boolean(hasPartTable));
    let line = 0;
    for (const row of db.prepare(query).iterate(sessionId)) {
      line += 1;
      if (row.role !== "user" && row.role !== "assistant") {
        continue;
      }
      const parts = readTextParts(row.text_parts);
      const inlineParts = readTextParts(row.inline_parts);
      const text = typeof row.user_text === "string"
        ? row.user_text.trim()
        : (parts.length ? parts : inlineParts).join("\n").trim();
      if (text) {
        yield {
          role: row.role,
          text,
          line,
          timestamp: typeof row.time_created === "number" ? new Date(row.time_created).toISOString() : null,
        };
      }
    }
  } finally {
    db.close();
  }
}

function readTextParts(value: unknown): string[] {
  if (typeof value !== "string") {
    return [];
  }
  return (JSON.parse(value) as unknown[]).filter((part): part is string => typeof part === "string" && Boolean(part.trim()));
}

