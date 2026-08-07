import { NextResponse } from "next/server";

import { searchTranscripts } from "@/lib/search";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") ?? "";
  const target = searchParams.get("target") ?? "";

  try {
    const results = await searchTranscripts(query, { target });

    return NextResponse.json(results);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";

    return NextResponse.json(
      {
        error: "Failed to search transcripts",
        message,
      },
      { status: 500 },
    );
  }
}
