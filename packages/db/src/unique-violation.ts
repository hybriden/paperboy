import { PG_UNIQUE_VIOLATION, pgErrorCode } from "./errors.js";

export const isUniqueViolation = (err: unknown): boolean => pgErrorCode(err) === PG_UNIQUE_VIOLATION;
