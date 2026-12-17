import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Cursor Chat Search",
  description: "Search local Cursor, Codex and OpenCode chat transcripts",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
