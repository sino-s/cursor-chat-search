import { notFound } from "next/navigation";

import { ChatDetail } from "../chat-detail";
import type { TranscriptSource } from "@/lib/transcripts";

type ChatDetailPageProps = {
  params: Promise<{
    parts: string[];
  }>;
  searchParams: Promise<{
    focus?: string;
    q?: string;
  }>;
};

export default async function ChatDetailPage({ params, searchParams }: ChatDetailPageProps) {
  const { parts } = await params;
  const { focus, q } = await searchParams;
  const resolved = resolveRouteParts(parts);

  if (!resolved) {
    notFound();
  }

  return <ChatDetail {...resolved} focus={focus} q={q} />;
}

function resolveRouteParts(parts: string[]) {
  if (parts.length === 2) {
    const [project, id] = parts;

    return {
      source: "project" as const,
      project: decodeURIComponent(project),
      id: decodeURIComponent(id),
    };
  }

  if (parts.length === 3) {
    const [source, project, id] = parts;

    if (!isTranscriptSource(source)) {
      return null;
    }

    return {
      source: normalizeTranscriptSource(source),
      project: decodeURIComponent(project),
      id: decodeURIComponent(id),
    };
  }

  return null;
}

function isTranscriptSource(value: string) {
  return value === "project" || value === "cli" || value === "codex" || value === "opencode" || value === "desktop";
}

function normalizeTranscriptSource(value: string): TranscriptSource {
  if (value === "cli" || value === "codex" || value === "opencode") {
    return value;
  }

  return "project";
}
