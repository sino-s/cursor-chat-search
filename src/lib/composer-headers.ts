import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { promisify } from "node:util";

import { getCursorGlobalStateDbPath } from "./paths";

type ComposerHeader = {
  composerId?: unknown;
  name?: unknown;
};

type ComposerHeadersPayload = {
  allComposers?: unknown;
};

const execFileAsync = promisify(execFile);
const COMPOSER_HEADERS_KEY = "composer.composerHeaders";
const SQLITE_OUTPUT_MAX_BUFFER = 10 * 1024 * 1024;

export async function readComposerTitleMap(
  dbPath = getCursorGlobalStateDbPath(),
): Promise<Map<string, string>> {
  try {
    await access(dbPath);
    const { stdout } = await execFileAsync(
      "sqlite3",
      [
        "-readonly",
        dbPath,
        `SELECT CAST(value AS TEXT) FROM ItemTable WHERE key = '${COMPOSER_HEADERS_KEY}' LIMIT 1;`,
      ],
      { maxBuffer: SQLITE_OUTPUT_MAX_BUFFER },
    );

    return parseComposerHeaders(String(stdout).trim());
  } catch {
    return new Map();
  }
}

function parseComposerHeaders(rawValue: string) {
  if (!rawValue) {
    return new Map<string, string>();
  }

  let payload: ComposerHeadersPayload;

  try {
    payload = JSON.parse(rawValue) as ComposerHeadersPayload;
  } catch {
    return new Map<string, string>();
  }

  if (!Array.isArray(payload.allComposers)) {
    return new Map<string, string>();
  }

  const titles = new Map<string, string>();

  for (const candidate of payload.allComposers) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }

    const header = candidate as ComposerHeader;
    if (typeof header.composerId !== "string" || typeof header.name !== "string") {
      continue;
    }

    const name = header.name.trim();
    if (name) {
      titles.set(header.composerId, name);
    }
  }

  return titles;
}
