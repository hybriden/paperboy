"use client";

import { DEFAULT_LOCALE } from "./lib/locale";

// Why: This replaces the root layout when that layout throws, so it must bring its own html and body.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang={DEFAULT_LOCALE}>
      <body>
        <div style={{ textAlign: "center", padding: "80px 24px", fontFamily: "system-ui, sans-serif" }}>
          <h1>Something went wrong</h1>
          <p>This site couldn&rsquo;t be loaded. It is usually temporary.</p>
          <button type="button" onClick={() => reset()}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
