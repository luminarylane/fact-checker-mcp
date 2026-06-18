/**
 * Shared hashing utilities.
 */

import { createHash } from "node:crypto";

/** Generate a short 12-char hex hash from a string (SHA-256 truncated). */
export function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}
