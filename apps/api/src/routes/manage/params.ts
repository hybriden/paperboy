import { z } from "zod";

export const LocaleQuery = z.object({ locale: z.string().optional() });
export const DocParams = z.object({ documentId: z.string() });
