"use client";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useState } from "react";

type SearchMatch = {
  role: "user" | "assistant";
  line: number;
  timestamp: string | null;
  snippet: string;
};

type SearchResult = {
  source: "project" | "cli" | "codex" | "opencode";
  id: string;
  title: string;
  firstMessageTitle: string;
  project: string;
  directoryName: string;
  workspacePath: string | null;
  filePath: string;
  matchCount: number;
  matches: SearchMatch[];
};

type SearchResponse = {
  query: string;
  target: string;
  searchedTranscripts: number;
  filteredTranscripts: number;
  totalMatches: number;
  results: SearchResult[];
};

type SavedSearchState = {
  query: string;
  resultFilter: string;
  data: SearchResponse | null;
};

const SEARCH_STATE_KEY = "cursor-chat-search:latest-search";

export default function Home() {
  const [savedState] = useState(readSavedSearchState);
  const [query, setQuery] = useState(savedState?.query ?? "");
  const [resultFilter, setResultFilter] = useState(savedState?.resultFilter ?? "");
  const [data, setData] = useState<SearchResponse | null>(savedState?.data ?? null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const refinedResults = useMemo(
    () => refineResults(data?.results ?? [], resultFilter),
    [data?.results, resultFilter],
  );

  useEffect(() => {
    saveSearchState({
      query,
      resultFilter,
      data,
    });
  }, [data, query, resultFilter]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
      setData(null);
      setError("");
      return;
    }

    setIsLoading(true);
    setError("");
    const params = new URLSearchParams({
      q: trimmedQuery,
    });

    try {
      const response = await fetch(`/api/search?${params.toString()}`);

      if (!response.ok) {
        throw new Error(`Search failed with status ${response.status}`);
      }

      const nextData = (await response.json()) as SearchResponse;
      setData(nextData);
      setResultFilter("");
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "検索に失敗しました");
      setData(null);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <main className="page">
      <div className="ambient ambientOne" />
      <div className="ambient ambientTwo" />

      <section className="hero" aria-labelledby="page-title">
        <div className="heroCopy">
          <p className="eyebrow">Private archive console</p>
          <h1 id="page-title">
            Cursor + Codex + OpenCode
            <span>Chat Search</span>
          </h1>
          <p className="lead">
            ローカルに残った Cursor、Codex、OpenCode の会話を、作業記憶のインデックスとして掘り起こします。
            キーワードを入れると transcript を横断して、該当箇所だけを短く並べます。
          </p>
        </div>

        <aside className="consoleCard" aria-label="検索対象の概要">
          <div className="consoleTop">
            <span />
            <span />
            <span />
          </div>
          <dl>
            <div>
              <dt>source</dt>
              <dd>Cursor + Codex + OpenCode</dd>
            </div>
            <div>
              <dt>scope</dt>
              <dd>project + cli + codex + opencode</dd>
            </div>
            <div>
              <dt>mode</dt>
              <dd>read only</dd>
            </div>
          </dl>
        </aside>
      </section>

      <section className="searchDock" aria-label="チャット検索">
        <div className="dockLabel">⌘ archive query</div>
        <form className="searchForm" onSubmit={handleSubmit}>
          <div className="fieldGroup primaryField">
            <label htmlFor="query">keyword</label>
            <input
              aria-label="検索キーワード"
              autoFocus
              id="query"
              placeholder="Next.js / エラー文 / 実装した機能名"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <button disabled={isLoading} type="submit">
            {isLoading ? "Scanning" : "Search"}
          </button>
        </form>
      </section>

      {error ? <p className="error">{error}</p> : null}

      {data ? (
        <section className="summary" aria-live="polite">
          <div>
            <strong>{refinedResults.length}</strong>
            <span>visible results</span>
          </div>
          <div>
            <strong>{data.results.length}</strong>
            <span>search results</span>
          </div>
          <div>
            <strong>{data.searchedTranscripts}</strong>
            <span>chats scanned</span>
          </div>
          <div>
            <strong>{data.totalMatches}</strong>
            <span>keyword hits</span>
          </div>
        </section>
      ) : null}

      {data?.results.length ? (
        <section className="resultRefine" aria-label="検索結果内の絞り込み">
          <label htmlFor="result-filter">filter within results</label>
          <input
            aria-label="検索結果内で絞り込み"
            id="result-filter"
            placeholder="プロジェクト名 / ディレクトリ名 / タイトル / 抜粋"
            type="search"
            value={resultFilter}
            onChange={(event) => setResultFilter(event.target.value)}
          />
        </section>
      ) : null}

      {data?.results.length === 0 ? (
        <p className="empty">一致するチャットは見つかりませんでした。別の言い回しで試してください。</p>
      ) : null}

      {(data?.results.length ?? 0) > 0 && refinedResults.length === 0 ? (
        <p className="empty">検索結果内の絞り込みに一致するカードはありません。</p>
      ) : null}

      {!data && !error ? (
        <section className="emptyState">
          <p>検索を始めると、会話ごとのカードと一致した抜粋がここに積み上がります。</p>
        </section>
      ) : null}

      <section className="results">
        {refinedResults.map((result) => (
          <article className="card" key={`${result.source}:${result.project}:${result.id}`}>
            <div className="cardHeader">
              <div>
                <p className="project">
                  <span className={`sourceBadge ${result.source}`}>{result.source}</span>
                  {result.directoryName}
                </p>
                <h2>{result.title}</h2>
                <p className="firstMessageTitle">
                  <span>first</span>
                  {result.firstMessageTitle}
                </p>
              </div>
              <span className="matchBadge">{result.matchCount} matches</span>
            </div>

            <div className="metadata">
              <p>
                <span>project</span>
                {result.project}
              </p>
              <p>
                <span>workspace</span>
                {result.workspacePath ?? "workspace path unknown"}
              </p>
            </div>

            <div className="snippets">
              {result.matches.map((match) => (
                <blockquote key={`${match.line}:${match.snippet}`}>
                  <div className="snippetMeta">
                    <span className={match.role}>{match.role}</span>
                    <span>{match.timestamp ?? `line ${match.line}`}</span>
                  </div>
                  <p>{match.snippet}</p>
                </blockquote>
              ))}
            </div>

            <Link className="conversationLink" href={buildConversationHref(result, query)}>
              Open conversation
            </Link>
          </article>
        ))}
      </section>
    </main>
  );
}

function buildConversationHref(result: SearchResult, query: string) {
  const firstMatch = result.matches[0];
  const params = new URLSearchParams();

  if (query.trim()) {
    params.set("q", query.trim());
  }

  if (firstMatch) {
    params.set("focus", String(firstMatch.line));
  }

  const queryString = params.toString();
  const hash = firstMatch ? `#line-${firstMatch.line}` : "";

  return `/chats/${encodeURIComponent(result.source)}/${encodeURIComponent(
    result.project,
  )}/${encodeURIComponent(result.id)}${
    queryString ? `?${queryString}` : ""
  }${hash}`;
}

function refineResults(results: SearchResult[], filter: string) {
  const normalizedFilter = filter.trim().toLocaleLowerCase();

  if (!normalizedFilter) {
    return results;
  }

  return results.filter((result) =>
    [
      result.title,
      result.firstMessageTitle,
      result.source,
      result.project,
      result.directoryName,
      result.workspacePath ?? "",
      ...result.matches.map((match) => match.snippet),
    ].some((value) => value.toLocaleLowerCase().includes(normalizedFilter)),
  );
}

function readSavedSearchState() {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const rawState = window.sessionStorage.getItem(SEARCH_STATE_KEY);

    return rawState ? (JSON.parse(rawState) as SavedSearchState) : null;
  } catch {
    return null;
  }
}

function saveSearchState(state: SavedSearchState) {
  try {
    window.sessionStorage.setItem(SEARCH_STATE_KEY, JSON.stringify(state));
  } catch {
    // Search still works if browser storage is unavailable.
  }
}
