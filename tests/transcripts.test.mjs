import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const cliPath = path.resolve("dist/cli/search.js");

function createFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "cursor-chat-search-"));
  const projectsDir = path.join(root, "projects");
  const projectDir = path.join(projectsDir, "example", "agent-transcripts", "session");

  mkdirSync(projectDir, { recursive: true });
  mkdirSync(path.join(root, "chats"), { recursive: true });

  writeFileSync(
    path.join(projectDir, "session.jsonl"),
    [
      JSON.stringify({ role: "user", message: "<user_query>Need Alpha</user_query>" }),
      JSON.stringify({ role: "assistant", message: "Alpha response" }),
      JSON.stringify({ role: "system", message: "ignored" }),
      "not json",
      JSON.stringify({ role: "assistant", message: "Second response" }),
      "",
    ].join("\n"),
  );

  return {
    root,
    projectsDir,
    env: {
      CURSOR_PROJECTS_DIR: projectsDir,
      CURSOR_CLI_CHATS_DIR: path.join(root, "chats"),
      CURSOR_WORKSPACE_STORAGE_DIR: path.join(root, "workspaceStorage"),
      CURSOR_GLOBAL_STATE_DB: path.join(root, "state.vscdb"),
      CODEX_STATE_DB: path.join(root, "state_5.sqlite"),
      OPENCODE_DB_PATH: path.join(root, "opencode.db"),
      CURSOR_CHAT_SEARCH_CACHE_DIR: path.join(root, "cache"),
    },
  };
}

function createCodexFixture() {
  const fixture = createFixture();
  const codexDir = path.join(fixture.root, "codex");
  const stateDbPath = path.join(codexDir, "state_5.sqlite");
  const modernRolloutPath = path.join(codexDir, "modern.jsonl");
  const legacyRolloutPath = path.join(codexDir, "legacy.jsonl");

  mkdirSync(codexDir, { recursive: true });
  writeFileSync(
    modernRolloutPath,
    [
      JSON.stringify({ type: "session_meta", payload: {} }),
      JSON.stringify({
        timestamp: "2026-08-14T00:00:00.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "<environment_context>ignored</environment_context>" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-08-14T00:00:01.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Need Codex Alpha" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-08-14T00:00:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Codex Alpha response" }],
        },
      }),
    ].join("\n"),
  );
  writeFileSync(
    legacyRolloutPath,
    [
      JSON.stringify({
        timestamp: "2026-08-13T00:00:00.000Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Need Legacy Alpha" },
      }),
      JSON.stringify({
        timestamp: "2026-08-13T00:00:01.000Z",
        type: "event_msg",
        payload: { type: "agent_message", message: "Legacy response" },
      }),
    ].join("\n"),
  );

  const quoteSql = (value) => `'${value.replaceAll("'", "''")}'`;
  execFileSync("sqlite3", [
    stateDbPath,
    [
      "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL, first_user_message TEXT NOT NULL, created_at_ms INTEGER, updated_at_ms INTEGER, recency_at_ms INTEGER);",
      `INSERT INTO threads VALUES ('modern-id', ${quoteSql(modernRolloutPath)}, '/workspace/codex-project', '', '', 1700000000000, 1780000000000, 1780000000000);`,
      `INSERT INTO threads VALUES ('legacy-id', ${quoteSql(legacyRolloutPath)}, '/workspace/legacy-project', 'Legacy title', '', 1700000000000, 1770000000000, 1770000000000);`,
    ].join(" "),
  ]);

  return {
    ...fixture,
    env: {
      ...fixture.env,
      CODEX_STATE_DB: stateDbPath,
    },
  };
}

function runCli(args, env) {
  const output = execFileSync(process.execPath, [cliPath, ...args], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });

  return JSON.parse(output);
}

test("streamed search preserves result fields and counts", (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runCli(["search", "alpha", "--target", "example", "--json"], fixture.env);

  assert.equal(result.query, "alpha");
  assert.equal(result.searchedTranscripts, 1);
  assert.equal(result.filteredTranscripts, 1);
  assert.equal(result.totalMatches, 2);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].source, "project");
  assert.equal(result.results[0].id, "session");
  assert.equal(result.results[0].title, "Need Alpha");
  assert.equal(result.results[0].matches.length, 2);
  assert.match(result.results[0].matches[0].snippet, /Alpha/);
});

test("sessions and detail use the streamed reader without changing their JSON shape", (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const sessions = runCli(["sessions", "--target", "example", "--json"], fixture.env);
  assert.equal(sessions.total, 1);
  assert.equal(sessions.sessions[0].messageCount, 3);
  assert.equal(sessions.sessions[0].firstMessageTitle, "Need Alpha");

  const detail = runCli(["detail", "project/example/session", "--json"], fixture.env);
  assert.equal(detail.transcript.fullId, "project/example/session");
  assert.equal(detail.transcript.messageCount, 3);
  assert.deepEqual(
    detail.messages.map((message) => message.line),
    [1, 2, 5],
  );
});

test("Codex readers support legacy and response_item rollout schemas", (t) => {
  const fixture = createCodexFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const sessions = runCli(["sessions", "--target", "codex", "--json"], fixture.env);
  assert.equal(sessions.total, 2);

  const modern = sessions.sessions.find((session) => session.id === "modern-id");
  assert.ok(modern);
  assert.equal(modern.firstMessageTitle, "Need Codex Alpha");
  assert.equal(modern.messageCount, 2);

  const legacy = sessions.sessions.find((session) => session.id === "legacy-id");
  assert.ok(legacy);
  assert.equal(legacy.title, "Legacy title");
  assert.equal(legacy.messageCount, 2);

  const search = runCli(["search", "codex alpha", "--target", "codex", "--json"], fixture.env);
  assert.equal(search.totalMatches, 2);
  assert.equal(search.results[0].id, "modern-id");

  const detail = runCli(["detail", "codex/codex-project/modern-id", "--json"], fixture.env);
  assert.equal(detail.transcript.messageCount, 2);
  assert.deepEqual(
    detail.messages.map((message) => message.line),
    [3, 4],
  );
});

test("persistent search cache handles different queries, updates and deleted transcripts", (t) => {
  const fixture = createCodexFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const projectPath = path.join(fixture.projectsDir, "example", "agent-transcripts", "session", "session.jsonl");
  const search = (query, ...options) => runCli(["search", query, ...options, "--json"], fixture.env);

  const first = search("alpha");
  assert.equal(first.totalMatches, 5);
  assert.deepEqual(search("ALPHA"), first);
  assert.equal(readdirSync(fixture.env.CURSOR_CHAT_SEARCH_CACHE_DIR).filter((name) => name.endsWith(".sqlite")).length, 1);
  assert.equal(search("日本語").totalMatches, 0);

  appendFileSync(projectPath, JSON.stringify({ role: "assistant", message: "日本語 日本語 A\"B\nC" }) + "\n");
  const updated = search("日本語", "--full");
  assert.equal(updated.totalMatches, 2);
  assert.equal(updated.results[0].matches[0].snippet, '日本語 日本語 A"B\nC');
  assert.deepEqual(search("日本語", "--full"), updated);
  assert.equal(search('a"b\nc').totalMatches, 1);
  assert.equal(search("日本語", "--target", "codex").totalMatches, 0);

  const db = new DatabaseSync(fixture.env.CODEX_STATE_DB);
  db.exec("UPDATE threads SET title = 'New title', cwd = '/workspace/renamed' WHERE id = 'modern-id'");
  db.close();
  const renamed = search("codex alpha", "--target", "renamed");
  assert.equal(renamed.results[0].title, "New title");
  assert.equal(renamed.totalMatches, 2);

  rmSync(projectPath);
  assert.equal(search("日本語").totalMatches, 0);
  assert.equal(search("alpha").searchedTranscripts, 2);
  writeFileSync(projectPath, JSON.stringify({ role: "user", message: "New Alpha session" }));
  assert.equal(search("alpha").totalMatches, 4);
});

test("Cursor CLI cache sees committed WAL writes and meta.json changes", (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const chatDir = path.join(fixture.env.CURSOR_CLI_CHATS_DIR, "workspace", "chat-id");
  mkdirSync(chatDir, { recursive: true });
  const metaPath = path.join(chatDir, "meta.json");
  writeFileSync(metaPath, JSON.stringify({ title: "Original title" }));

  const db = new DatabaseSync(path.join(chatDir, "store.db"));
  try {
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)");
    const insert = db.prepare("INSERT INTO blobs VALUES (?, ?)");
    insert.run("1", JSON.stringify({ role: "user", content: "First CLI message" }));
    const search = () => runCli(["search", "cli message", "--target", "cli", "--full", "--json"], fixture.env);

    const first = search();
    assert.equal(first.totalMatches, 1);
    assert.equal(first.results[0].title, "Original title");
    assert.deepEqual(search(), first);

    insert.run("2", JSON.stringify({ role: "assistant", content: "Second CLI message" }));
    const updated = search();
    assert.equal(updated.totalMatches, 2);
    assert.equal(updated.results[0].matches.length, 2);
    writeFileSync(metaPath, JSON.stringify({ title: "Renamed title" }));
    assert.equal(search().results[0].title, "Renamed title");
  } finally {
    db.close();
  }
});

test("OpenCode search, sessions and detail support legacy and both v2 message layouts", (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const db = new DatabaseSync(fixture.env.OPENCODE_DB_PATH);
  t.after(() => db.close());
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, data TEXT);
    INSERT INTO session VALUES
      ('legacy', '/workspace/old-project', 'Legacy title', 1700000000000),
      ('migrated', '/workspace/old-project', 'Old copy', 1700000000000);
    INSERT INTO message VALUES
      ('m1', 'legacy', 1700000000000, '{"role":"user"}'),
      ('m2', 'legacy', 1700000000001, '{"role":"assistant"}'),
      ('m3', 'migrated', 1700000000000, '{"role":"user"}');
    INSERT INTO part VALUES
      ('p2', 'm1', '{"type":"text","text":"second"}'),
      ('p1', 'm1', '{"type":"text","text":"OpenCode Alpha"}'),
      ('p3', 'm2', '{"type":"tool","text":"hidden Alpha"}'),
      ('p4', 'm2', '{"type":"text","text":"hidden Alpha","synthetic":true}'),
      ('p5', 'm2', '{"type":"text","text":"Legacy Alpha response"}'),
      ('p6', 'm3', '{"type":"text","text":"Old Alpha copy"}');
  `);
  const search = () => runCli(["search", "Alpha", "--target", "opencode", "--full", "--json"], fixture.env);
  assert.equal(search().totalMatches, 3);

  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    INSERT INTO session_v2 VALUES ('migrated', '/workspace/new-project', 'OpenCode title', 1700000000002);
    INSERT INTO session_message VALUES
      ('v3', 'migrated', 'assistant', 3, 1700000000002, '{"content":[{"type":"text","text":"Inline Alpha response"},{"type":"reasoning","text":"hidden Alpha"}]}'),
      ('v1', 'migrated', 'user', 1, 1700000000000, '{"text":"New Alpha prompt"}'),
      ('v2', 'migrated', 'system', 2, 1700000000001, '{"text":"hidden Alpha"}');
  `);
  let result = search();
  assert.equal(result.totalMatches, 4);
  assert.equal(result.results.length, 2);
  const migrated = result.results.find((session) => session.id === "migrated");
  assert.equal(migrated.source, "opencode");
  assert.equal(migrated.title, "OpenCode title");
  assert.equal(migrated.workspacePath, "/workspace/new-project");
  assert.equal(migrated.firstMessageTitle, "New Alpha prompt");
  assert.equal(migrated.matches[1].snippet, "Inline Alpha response");

  db.exec(`
    CREATE TABLE session_part (session_id TEXT, message_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
    INSERT INTO session_message VALUES
      ('v4', 'migrated', 'assistant', 4, 1700000000003, '{"content":[]}');
    INSERT INTO session_part VALUES
      ('migrated', 'v4', 2, 'text', '{"type":"text","text":"second"}'),
      ('migrated', 'v4', 0, 'text', '{"type":"text","text":"Split Alpha response"}'),
      ('migrated', 'v4', 1, 'tool', '{"type":"tool","text":"hidden Alpha"}');
  `);
  result = search();
  assert.equal(result.totalMatches, 5);
  assert.equal(result.results[0].id, "migrated");
  const match = result.results[0].matches[2];
  assert.equal(match.snippet, "Split Alpha response\nsecond");
  const sessions = runCli(["sessions", "--target", "opencode", "--json"], fixture.env);
  assert.equal(sessions.total, 2);
  assert.equal(sessions.sessions[0].messageCount, 3);
  const detail = runCli(["detail", "opencode/new-project/migrated", String(match.line), "--json"], fixture.env);
  assert.equal(detail.message.text, match.snippet);
  assert.equal(detail.message.timestamp, "2023-11-14T22:13:20.003Z");

  db.exec("UPDATE session_part SET data = '{\"type\":\"text\",\"text\":\"Edited response\"}' WHERE ordinal = 0");
  assert.equal(search().totalMatches, 4);
  db.exec("DELETE FROM session WHERE id = 'legacy'");
  assert.equal(search().totalMatches, 2);
});
