import { resolve, sep } from "node:path";
import { AppError } from "@paperboy/db";

export function uploadPath(uploadsDir: string, ...segments: string[]): string {
  const root = resolve(uploadsDir);
  const path = resolve(root, ...segments);
  if (!path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) throw new AppError(404, "not_found", "No such file");
  return path;
}
