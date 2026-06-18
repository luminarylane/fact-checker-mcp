/**
 * Content verification service (GATE tool).
 * Extracts claims, verifies each against cache + Haiku, and returns verdicts.
 */

import logger from "../lib/logger.js";
import { cacheGet, cacheSet } from "../lib/cache.js";
import { fingerprintClaim } from "../lib/fingerprint.js";
import { callHaiku } from "../lib/haiku.js";
import { VERIFICATION_SYSTEM_PROMPT } from "../lib/prompts.js";
import { wrapUntrusted } from "../lib/safety.js";
import { extractClaims } from "./extract.js";
import {
  calculateHaikuCost,
  sumCosts,
  VERIFICATION_STATUSES,
  ValidationError,
  type CacheEntry,
  type ContentVerdict,
  type CostMetadata,
  type VerificationStatus,
  type VerifiedClaim,
  type VerifyContentInput,
  type VerifyContentResult,
  type VerifyContentSummary,
} from "../types.js";

/** Shape returned by Haiku for a single claim verification. */
interface HaikuVerificationResult {
  status: VerificationStatus;
  confidence: number;
  evidence: string;
  correctedText?: string;
}

const VALID_STATUSES: Set<string> = new Set(VERIFICATION_STATUSES);

/** Default cap on claims to verify — prevents runaway Haiku costs on large content. */
const DEFAULT_MAX_CLAIMS = 20;

function isValidStatus(s: string): s is VerificationStatus {
  return VALID_STATUSES.has(s);
}

/** Result from verifyContent — includes cost metadata for attribution. */
export interface VerifyContentWithCost extends VerifyContentResult {
  _cost: CostMetadata | null;
}

/** Typed error for input validation — enables reliable classification in MCP/REST error handlers. */
export class ContentValidationError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "ContentValidationError";
  }
}

/**
 * Verify all claims in content through cache-aware Haiku verification.
 *
 * Flow: extract claims → fingerprint → cache check → Haiku verify → cache store → verdict
 */
export async function verifyContent(
  input: VerifyContentInput,
): Promise<VerifyContentWithCost> {
  if (!input.content.trim()) {
    throw new ContentValidationError("Content must not be empty");
  }

  if (
    input.maxClaims !== undefined &&
    (!Number.isInteger(input.maxClaims) || input.maxClaims < 1)
  ) {
    throw new ContentValidationError("maxClaims must be a positive integer");
  }

  const startTime = Date.now();
  const contentPreview = input.content.slice(0, 80).replace(/\n/g, " ");
  logger.info(
    `[verify-content] Starting verification — content: "${contentPreview}..." (${input.content.length} chars)`,
  );

  // 1. Extract claims from content
  const extractResult = await extractClaims({ text: input.content });
  const allClaims = extractResult.claims;
  const costs: CostMetadata[] = [extractResult._cost];

  const maxClaims = input.maxClaims ?? DEFAULT_MAX_CLAIMS;
  const truncated = allClaims.length > maxClaims;
  const rawClaims = truncated ? allClaims.slice(0, maxClaims) : allClaims;

  logger.info(
    `[verify-content] Extracted ${allClaims.length} claims in ${Date.now() - startTime}ms` +
      (truncated
        ? ` — capped to ${maxClaims} (pass maxClaims to increase)`
        : ""),
  );

  if (rawClaims.length === 0) {
    logger.info(`[verify-content] No claims found — returning publish`);
    return {
      claims: [],
      verdict: "publish",
      summary: {
        total: 0,
        verified: 0,
        unverifiable: 0,
        flagged: 0,
        cached: 0,
      },
      _cost: sumCosts(costs),
    };
  }

  // 2. Prepare webContext wrapping (once, shared across all claims)
  const wrappedWebContext = input.webContext
    ?.map((ctx, i) => wrapUntrusted(JSON.stringify(ctx), `web-context-${i}`))
    .join("\n\n");

  // 3. Verify each claim in parallel — uses allSettled for graceful partial failures
  const settled = await Promise.allSettled(
    rawClaims.map(async (claim) => {
      // Fingerprint and check cache
      const fp = await fingerprintClaim(claim.text);
      const cached = await cacheGet(fp);

      if (cached) {
        logger.info(
          `[verify-content] Claim "${claim.text.slice(0, 50)}..." — cache HIT (fp=${fp})`,
        );
        // Merge current claim metadata (id, position, context) with cached verification results
        const merged: VerifiedClaim = {
          ...claim,
          status: cached.result.status,
          confidence: cached.result.confidence,
          evidence: cached.result.evidence,
          correctedText: cached.result.correctedText,
        };
        return { claim: merged, fromCache: true };
      }

      // Build user message for Haiku
      const parts: string[] = [wrapUntrusted(claim.text, "claim")];

      if (input.brandData) {
        parts.push(
          wrapUntrusted(JSON.stringify(input.brandData), "brand-data"),
        );
      }

      if (wrappedWebContext) {
        parts.push(wrappedWebContext);
      }

      const userMessage = parts.join("\n\n");

      // Call Haiku for verification
      const {
        data: raw,
        usage,
        model,
      } = await callHaiku<HaikuVerificationResult>(
        VERIFICATION_SYSTEM_PROMPT,
        userMessage,
      );
      costs.push(calculateHaikuCost(usage, model));

      // Validate response
      if (
        !raw ||
        typeof raw !== "object" ||
        !isValidStatus(raw.status) ||
        (raw.correctedText !== undefined &&
          typeof raw.correctedText !== "string")
      ) {
        throw new Error(
          `Invalid verification response: ${JSON.stringify(raw).slice(0, 200)}`,
        );
      }

      const confidence = Math.max(0, Math.min(1, Number(raw.confidence) || 0));

      const verified: VerifiedClaim = {
        ...claim,
        status: raw.status,
        confidence,
        evidence: raw.evidence || "",
        correctedText: raw.correctedText,
      };

      // Cache the result
      const entry: CacheEntry = {
        claim: claim.text,
        fingerprint: fp,
        result: verified,
        cachedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), // placeholder — TTL handled by Redis
      };
      await cacheSet(fp, entry, claim.durability);

      logger.info(
        `[verify-content] Claim "${claim.text.slice(0, 50)}..." — ${raw.status} (confidence=${confidence}, fp=${fp})`,
      );

      return { claim: verified, fromCache: false };
    }),
  );

  // Collect results — failed claims become unverifiable instead of crashing the batch
  const results = settled.map((result, i) => {
    if (result.status === "fulfilled") return result.value;

    const reason =
      result.reason instanceof Error
        ? result.reason.message
        : String(result.reason);
    logger.error(
      `[verify-content] Claim ${i} failed: ${reason} — treating as unverifiable`,
    );

    return {
      claim: {
        ...rawClaims[i],
        status: "unverifiable" as const,
        confidence: 0,
        evidence: `Verification failed: ${reason}`,
      } satisfies VerifiedClaim,
      fromCache: false,
    };
  });

  const verifiedClaims = results.map((r) => r.claim);

  // 4. Compute verdict and summary in a single pass
  const summary: VerifyContentSummary = {
    total: verifiedClaims.length,
    verified: 0,
    unverifiable: 0,
    flagged: 0,
    cached: results.filter((r) => r.fromCache).length,
  };
  let hasRefuted = false;
  let hasNonVerified = false;

  for (const c of verifiedClaims) {
    switch (c.status) {
      case "verified":
        summary.verified++;
        break;
      case "unverifiable":
        summary.unverifiable++;
        hasNonVerified = true;
        break;
      case "refuted":
        summary.flagged++;
        hasRefuted = true;
        break;
      case "partially_verified":
        summary.flagged++;
        hasNonVerified = true;
        break;
      default: {
        const _exhaustive: never = c.status;
        throw new Error(`Unknown verification status: ${_exhaustive}`);
      }
    }
  }

  let verdict: ContentVerdict;
  if (hasRefuted) {
    verdict = "block";
  } else if (hasNonVerified) {
    verdict = "revise";
  } else {
    verdict = "publish";
  }

  // 5. Build correctedContent (only if verdict !== publish)
  let correctedContent: string | undefined;
  if (verdict !== "publish") {
    correctedContent = input.content;
    // Sort by text length descending to replace longest claims first (avoids substring interference)
    const flagged = verifiedClaims
      .filter(
        (c): c is VerifiedClaim & { correctedText: string } =>
          !!c.correctedText && c.status !== "verified",
      )
      .sort((a, b) => b.text.length - a.text.length);

    for (const claim of flagged) {
      const before: string = correctedContent;
      correctedContent = correctedContent.replaceAll(
        claim.text,
        claim.correctedText,
      );
      if (correctedContent === before) {
        logger.warn(
          `[verify-content] correctedText replacement had no effect for claim: "${claim.text.slice(0, 80)}"`,
        );
      }
    }
  }

  const elapsed = Date.now() - startTime;
  logger.info(
    `[verify-content] Done in ${elapsed}ms — verdict=${verdict} total=${summary.total} verified=${summary.verified} flagged=${summary.flagged} unverifiable=${summary.unverifiable} cached=${summary.cached}`,
  );

  return {
    claims: verifiedClaims,
    verdict,
    summary,
    correctedContent,
    _cost: sumCosts(costs),
  };
}
