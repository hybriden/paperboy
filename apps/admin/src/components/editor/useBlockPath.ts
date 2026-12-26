import { useState } from "react";
import type { ContentDetail } from "@paperboy/shared";
import { blockAtPath, type BlockPath } from "../../lib/block-path.js";

// Why: These hooks must run above the Editor's loading and error returns, or React throws for a changed hook count.
export function useBlockPath(form: ContentDetail | null) {
  const [blockPath, setBlockPath] = useState<BlockPath>([]);
  const formData = form?.data;
  if (blockPath.length > 0 && formData && !blockAtPath(formData, blockPath)) setBlockPath([]);
  return { blockPath, setBlockPath };
}
