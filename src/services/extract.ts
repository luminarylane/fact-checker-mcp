/**
 * Claim extraction service.
 * Uses Haiku to extract verifiable claims from text with type and durability hints.
 */

import { shortHash } from "../lib/hash.js";
import { callHaiku } from "../lib/haiku.js";
import { EXTRACTION_SYSTEM_PROMPT } from "../lib/prompts.js";
import { wrapUntrusted } from "../lib/safety.js";
import {
  calculateHaikuCost,
  type Claim,
  type ClaimType,
  type CostMetadata,
  type ExtractClaimsInput,
  type ExtractClaimsResult,
} from "../types.js";

/** Raw claim shape returned by Haiku (before we add the id). */
type RawClaim = Omit<Claim, "id" | "source">;

/** Result from extractClaims — includes cost metadata for attribution. */
export interface ExtractClaimsWithCost extends ExtractClaimsResult {
  _cost: CostMetadata;
}

/**
 * Extract verifiable claims from text.
 *
 * @param input - text to analyse and optional type filter
 * @returns structured result with claims, summary counts, and cost metadata
 */
export async function extractClaims(
  input: ExtractClaimsInput,
): Promise<ExtractClaimsWithCost> {
  if (!input.text.trim()) {
    throw new Error("Text must not be empty");
  }

  const wrappedText = wrapUntrusted(input.text, "extract-claims-input");
  const {
    data: rawClaims,
    usage,
    model,
  } = await callHaiku<unknown>(EXTRACTION_SYSTEM_PROMPT, wrappedText);

  if (!Array.isArray(rawClaims)) {
    throw new Error(
      `Expected array from Haiku, got ${typeof rawClaims}: ${JSON.stringify(rawClaims).slice(0, 200)}`,
    );
  }

  let claims: Claim[] = (rawClaims as RawClaim[]).map((raw) => ({
    ...raw,
    id: shortHash(raw.text),
  }));

  if (input.claimTypes?.length) {
    const allowed = new Set<ClaimType>(input.claimTypes);
    claims = claims.filter((c) => allowed.has(c.type));
  }

  const byType: Partial<Record<ClaimType, number>> = {};
  for (const c of claims) {
    byType[c.type] = (byType[c.type] || 0) + 1;
  }

  return {
    claims,
    summary: { total: claims.length, byType },
    _cost: calculateHaikuCost(usage, model),
  };
}
