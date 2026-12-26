import { ApiError } from "../../lib/api.js";
import { Skeleton } from "../ui/skeleton.js";

export function EditorLoadError({ error: err }: { error: Error }) {
    const msg = err instanceof ApiError && err.status === 403 ? "You don't have access to this content." : "Failed to load content.";
    return <div className="grid h-full place-items-center text-muted">{msg}</div>;
}

export function EditorSkeleton() {
  return (
    <div className="space-y-4 p-6" aria-busy>
      <Skeleton className="h-8 w-1/3" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
