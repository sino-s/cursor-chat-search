import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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
