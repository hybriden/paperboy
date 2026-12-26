import { publicFileResponse } from "../lib/public-file";

export const dynamic = "force-dynamic"; // Why: Prerendering would call the CMS, which isn't reachable at build time.

export async function GET(): Promise<Response> {
  return publicFileResponse("indexnow.txt");
}
