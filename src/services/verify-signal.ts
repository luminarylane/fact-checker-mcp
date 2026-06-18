/**
 * Signal verification service (SENSE tool).
 * Verifies a single inbound claim against cache + Haiku and returns a trust assessment.
 */

import logger from "../lib/logger.js";
import { signalCacheGet, signalCacheSet } from "../lib/cache.js";
import { fingerprintClaim } from "../lib/fingerprint.js";
import { callHaiku } from "../lib/haiku.js";
import { SIGNAL_VERIFICATION_PROMPT } from "../lib/prompts.js";
import { wrapUntrusted } from "../lib/safety.js";
import {
  calculateHaikuCost,
  SIGNAL_RECOMMENDATIONS,
  SIGNAL_VERDICTS,
  ValidationError,
  type CostMetadata,
  type Durability,
  type SignalCacheEntry,
  type SignalRecommendation,
  type SignalVerdict,
  type VerifySignalInput,
  type VerifySignalResult,
} from "../types.js";

/** Shape returned by Haiku for signal verification. */
interface HaikuSignalResult {
  signal: string;
  confidence: number;
  recommendation: string;
  evidence: string;
}

const VALID_VERDICTS: Set<string> = new Set(SIGNAL_VERDICTS);
const VALID_RECOMMENDATIONS: Set<string> = new Set(SIGNAL_RECOMMENDATIONS);

function isValidVerdict(s: string): s is SignalVerdict {
  return VALID_VERDICTS.has(s);
}

function isValidRecommendation(s: string): s is SignalRecommendation {
  return VALID_RECOMMENDATIONS.has(s);
}

/** Result from verifySignal — includes cost metadata for attribution. */
export interface VerifySignalWithCost extends VerifySignalResult {
  _cost: CostMetadata | null;
}

export class SignalValidationError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "SignalValidationError";
  }
}

/**
 * Verify a single inbound signal claim through cache-aware Haiku verification.
 *
 * Flow: validate → fingerprint → cache check → Haiku verify → cache store → result
 */
export async function verifySignal(
  input: VerifySignalInput,
): Promise<VerifySignalWithCost> {
  if (!input.claim.trim()) {
    throw new SignalValidationError("Claim must not be empty");
  }

  const startTime = Date.now();
  const claimPreview = input.claim.slice(0, 80).replace(/\n/g, " ");
  logger.info(
    `[verify-signal] Starting verification — claim: "${claimPreview}..."`,
  );

  // 1. Fingerprint and check cache
  const fp = await fingerprintClaim(input.claim);
  const cached = await signalCacheGet(fp);

  if (cached) {
    logger.info(
      `[verify-signal] Cache HIT (fp=${fp}) — returning cached result`,
    );
    return {
      ...cached.result,
      fromCache: true,
      cachedAt: cached.cachedAt,
      _cost: null, // No Haiku call — no cost
    };
  }

  // 2. Build user message for Haiku
  const parts: string[] = [wrapUntrusted(input.claim, "signal-claim")];

  if (input.source) {
    parts.push(wrapUntrusted(input.source, "signal-source"));
  }

  if (input.brandId) {
    parts.push(`Brand ID: ${input.brandId}`);
  }

  if (input.webContext?.length) {
    for (let i = 0; i < input.webContext.length; i++) {
      parts.push(
        wrapUntrusted(JSON.stringify(input.webContext[i]), `web-context-${i}`),
      );
    }
  }

  const userMessage = parts.join("\n\n");

  // 3. Call Haiku for verification
  const {
    data: raw,
    usage,
    model,
  } = await callHaiku<HaikuSignalResult>(
    SIGNAL_VERIFICATION_PROMPT,
    userMessage,
  );

  // 4. Validate response
  if (
    !raw ||
    typeof raw !== "object" ||
    !isValidVerdict(raw.signal) ||
    !isValidRecommendation(raw.recommendation)
  ) {
    throw new Error(
      `Invalid signal verification response: ${JSON.stringify(raw).slice(0, 200)}`,
    );
  }

  const confidence = Math.max(0, Math.min(1, Number(raw.confidence) || 0));

  // 5. Infer durability for caching — exhaustive to catch new verdicts at compile time
  let durability: Durability;
  switch (raw.signal) {
    case "verified":
      durability = "durable";
      break;
    case "likely_true":
    case "uncertain":
    case "likely_false":
    case "contradicted":
      durability = "transient";
      break;
    default: {
      const _exhaustive: never = raw.signal;
      throw new Error(`Unknown signal verdict: ${_exhaustive}`);
    }
  }

  // 6. Build result
  const costMeta = calculateHaikuCost(usage, model);
  const result: VerifySignalResult = {
    signal: raw.signal,
    confidence,
    recommendation: raw.recommendation,
    evidence: raw.evidence || "",
    flaggedClaims: [],
    summary: `Signal "${claimPreview}" assessed as ${raw.signal} (confidence: ${confidence})`,
    fromCache: false,
  };

  // 7. Cache the result
  const entry: SignalCacheEntry = {
    claim: input.claim,
    fingerprint: fp,
    result,
    cachedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  await signalCacheSet(fp, entry, durability);

  const elapsed = Date.now() - startTime;
  logger.info(
    `[verify-signal] Done in ${elapsed}ms — signal=${raw.signal} confidence=${confidence} recommendation=${raw.recommendation}`,
  );

  return { ...result, _cost: costMeta };
}
