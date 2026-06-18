/**
 * SPO-based semantic fingerprinting for claims.
 * Extracts a Subject-Predicate-Object triple via Haiku, then hashes it
 * to produce a stable fingerprint that's identical for equivalent claims.
 */

import type { SpoTriple } from "../types.js";
import { callHaiku } from "./haiku.js";
import { shortHash } from "./hash.js";
import { SPO_SYSTEM_PROMPT } from "./prompts.js";

/**
 * Generate a semantic fingerprint for a claim.
 * Equivalent claims (different wording, same meaning) produce the same fingerprint.
 */
export async function fingerprintClaim(claimText: string): Promise<string> {
  if (!claimText.trim()) {
    throw new Error("Claim text must not be empty");
  }

  const { data: triple } = await callHaiku<SpoTriple>(
    SPO_SYSTEM_PROMPT,
    claimText,
  );

  if (
    !triple ||
    typeof triple !== "object" ||
    typeof triple.subject !== "string" ||
    typeof triple.predicate !== "string" ||
    typeof triple.object !== "string"
  ) {
    throw new Error(
      `Invalid SPO triple: expected {subject, predicate, object} strings, got ${JSON.stringify(triple)}`,
    );
  }

  if (!triple.subject || !triple.predicate || !triple.object) {
    throw new Error(
      `Empty SPO field: subject="${triple.subject}", predicate="${triple.predicate}", object="${triple.object}"`,
    );
  }

  const canonical = JSON.stringify([
    triple.subject.trim().toLowerCase(),
    triple.predicate.trim().toLowerCase(),
    triple.object.trim().toLowerCase(),
  ]);
  return shortHash(canonical);
}
