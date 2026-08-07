import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getWorkspaceStorageDir } from "./paths";

export type WorkspaceMetadata = {
  workspacePath: string;
  directoryName: string;
};

type WorkspaceJson = {
  folder?: unknown;
};

export async function readWorkspaceProjectMap(
  workspaceStorageDir = getWorkspaceStorageDir(),
) {
  const workspaceFiles = await findWorkspaceJsonFiles(workspaceStorageDir);
  const entries = await Promise.all(workspaceFiles.map(readWorkspaceEntry));

  return new Map(
    entries.filter((entry): entry is [string, WorkspaceMetadata] => entry !== null),
  );
}

async function findWorkspaceJsonFiles(rootDir: string) {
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
        await walk(entryPath);
        continue;
      }

      if (entry.isFile() && entry.name === "workspace.json") {
        files.push(entryPath);
      }
    }
  }

  await walk(rootDir);
  return files;
}

async function readWorkspaceEntry(filePath: string) {
  let raw: WorkspaceJson;

  try {
    raw = JSON.parse(await readFile(filePath, "utf8")) as WorkspaceJson;
  } catch {
    return null;
  }

  if (typeof raw.folder !== "string") {
    return null;
  }

  const workspacePath = parseWorkspacePath(raw.folder);

  if (!workspacePath) {
    return null;
  }

  return [
    encodeCursorProjectName(workspacePath),
    {
      workspacePath,
      directoryName: path.basename(workspacePath),
    },
  ] as const;
}

function parseWorkspacePath(folder: string) {
  if (folder.startsWith("file://")) {
    try {
      return fileURLToPath(folder);
    } catch {
      return null;
    }
  }

  return folder;
}

function encodeCursorProjectName(workspacePath: string) {
  return path
    .resolve(workspacePath)
    .split(path.sep)
    .filter(Boolean)
    .map((segment) => segment.replace(/[^a-zA-Z0-9]/g, "-"))
    .join("-");
}
