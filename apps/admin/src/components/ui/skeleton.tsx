export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded bg-line/50 ${className}`} />;
}

export function SkeletonRows({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className={`h-12 animate-pulse border-b border-line bg-line/30 last:border-0 ${className}`} />
      ))}
    </>
  );
}
