import Link from "next/link";
import { notFound } from "next/navigation";

import { readTranscriptById, type TranscriptSource } from "@/lib/transcripts";

type ChatDetailProps = {
  project: string;
  id: string;
  source?: TranscriptSource;
  focus?: string;
  q?: string;
};

export async function ChatDetail({ project, id, source, focus, q }: ChatDetailProps) {
  const transcript = await readTranscriptById(project, id, source);
  const focusLine = Number(focus);
  const hasFocusLine = Number.isInteger(focusLine) && focusLine > 0;
  const query = q?.trim() ?? "";

  if (!transcript) {
    notFound();
  }

  return (
    <main className="page detailPage">
      <div className="ambient ambientOne" />
      <div className="ambient ambientTwo" />

      <Link className="backLink" href="/">
        Back to search
      </Link>

      <section className="detailHero" aria-labelledby="chat-title">
        <p className="eyebrow">Conversation archive</p>
        <h1 id="chat-title">{transcript.title}</h1>
        <p className="detailFirstMessage">
          <span>first message</span>
          {transcript.firstMessageTitle}
        </p>
        <dl className="detailMeta">
          <div>
            <dt>source</dt>
            <dd>{transcript.source}</dd>
          </div>
          <div>
            <dt>directory</dt>
            <dd>{transcript.directoryName}</dd>
          </div>
          <div>
            <dt>project</dt>
            <dd>{transcript.project}</dd>
          </div>
          <div>
            <dt>workspace</dt>
            <dd>{transcript.workspacePath ?? "workspace path unknown"}</dd>
          </div>
          <div>
            <dt>messages</dt>
            <dd>{transcript.messages.length}</dd>
          </div>
          {hasFocusLine ? (
            <div>
              <dt>focused line</dt>
              <dd>{focusLine}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className="conversation" aria-label="会話本文">
        {transcript.messages.map((message, index) => {
          const isFocused = hasFocusLine && message.line === focusLine;
          const containsQuery =
            query.length > 0 && message.text.toLocaleLowerCase().includes(query.toLocaleLowerCase());

          return (
            <article
              className={`message ${message.role}${isFocused ? " focused" : ""}${
                !isFocused && containsQuery ? " queryHit" : ""
              }`}
              id={`line-${message.line}`}
              key={`${message.line}:${index}`}
            >
              <header>
                <span>{message.role}</span>
                <span>
                  {isFocused ? "focused hit / " : ""}
                  {message.timestamp ?? `line ${message.line}`}
                </span>
              </header>
              <p>{message.text}</p>
            </article>
          );
        })}
      </section>
    </main>
  );
}
