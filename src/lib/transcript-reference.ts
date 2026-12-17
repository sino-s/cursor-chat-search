import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";

import type { TranscriptReader } from "./transcripts";

export type TranscriptReference = {
  key: string;
  revision: string;
  loadReader: () => Promise<TranscriptReader | null>;
};

export function fileRevision(stats: Stats) {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs];
}

export async function readFileRevision(filePath: string) {
  const stats = await stat(filePath).catch(() => null);
  return stats ? fileRevision(stats) : null;
}

export function referenceForReader(
  reader: TranscriptReader,
  stats: Stats,
): TranscriptReference {
  const { readMessages: _readMessages, ...metadata } = reader;

  return {
    key: JSON.stringify([reader.source, reader.filePath, reader.project, reader.id]),
    revision: JSON.stringify([fileRevision(stats), metadata]),
    loadReader: async () => reader,
  };
}
