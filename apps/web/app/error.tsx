"use client";

// Why: The error message is left out because a delivery error can carry internal detail and this is a public site.
export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="notfound">
      <h1>Something went wrong</h1>
      <p>This page couldn&rsquo;t be loaded. It is usually temporary.</p>
      <p>
        <button type="button" onClick={() => reset()}>
          Try again
        </button>
      </p>
    </div>
  );
}
