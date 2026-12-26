import { useEffect, useRef } from "react";
import { isString } from "../lib/narrow.js";
import { useToast } from "./ui/toast.js";

// Why: Declared here because importing it from main.tsx would make the entry module a circular import.
export const QUERY_ERROR_EVENT = "pb:queryerror";

const COALESCE_MS = 3000;

export function QueryErrorToaster() {
  const toast = useToast();
  const lastRef = useRef<{ message: string; at: number }>({ message: "", at: 0 });

  useEffect(() => {
    const onError = (e: Event) => {
      const detail: unknown = e instanceof CustomEvent ? e.detail : null;
      const message = isString(detail) ? detail : "Request failed";
      const now = Date.now();
      const last = lastRef.current;
      if (last.message === message && now - last.at < COALESCE_MS) return;
      lastRef.current = { message, at: now };
      toast.error("Couldn’t load that", message);
    };
    window.addEventListener(QUERY_ERROR_EVENT, onError);
    return () => window.removeEventListener(QUERY_ERROR_EVENT, onError);
  }, [toast]);

  return null;
}
