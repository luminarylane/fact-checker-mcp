/**
 * Core types for the Fact-Checker MCP service.
 * Uses string literal unions (not enums) per codebase convention.
 */

// --- Literal Unions ---

export const CLAIM_TYPES = [
  "statistic",
  "company_fact",
  "quote",
  "product_claim",
  "market_assertion",
  "opinion",
] as const;

export type ClaimType = (typeof CLAIM_TYPES)[number];

export const DURABILITIES = [
  "permanent",
  "durable",
  "transient",
  "volatile",
] as const;

export type Durability = (typeof DURABILITIES)[number];

export const VERIFICATION_STATUSES = [
  "verified",
  "refuted",
  "unverifiable",
  "partially_verified",
] as const;

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const SIGNAL_VERDICTS = [
  "verified",
  "likely_true",
  "uncertain",
  "likely_false",
  "contradicted",
] as const;

export type SignalVerdict = (typeof SIGNAL_VERDICTS)[number];

export const SIGNAL_RECOMMENDATIONS = [
  "safe_to_act",
  "proceed_with_caution",
  "do_not_act",
  "needs_human_review",
] as const;

export type SignalRecommendation = (typeof SIGNAL_RECOMMENDATIONS)[number];

export type ContentVerdict = "publish" | "revise" | "block";

// --- SPO Triple ---

export interface SpoTriple {
  subject: string;
  predicate: string;
  object: string;
}

// --- Interfaces ---

export interface Claim {
  id: string;
  text: string;
  type: ClaimType;
  durability: Durability;
  context: string;
  position: number;
  source?: string;
}

export interface ExtractClaimsInput {
  text: string;
  claimTypes?: ClaimType[];
}

export interface ExtractClaimsResult {
  claims: Claim[];
  summary: {
    total: number;
    byType: Partial<Record<ClaimType, number>>;
  };
}

export interface VerifiedClaim extends Claim {
  status: VerificationStatus;
  confidence: number;
  evidence: string;
  correctedText?: string;
}

export interface CacheEntry {
  claim: string;
  fingerprint: string;
  result: VerifiedClaim;
  cachedAt: string;
  expiresAt: string;
}

export interface VerifyContentInput {
  content: string;
  brandData?: Record<string, unknown>;
  webContext?: Record<string, unknown>[];
  maxClaims?: number;
}

export interface VerifyContentSummary {
  total: number;
  verified: number;
  unverifiable: number;
  flagged: number;
  cached: number;
}

export interface VerifyContentResult {
  claims: VerifiedClaim[];
  verdict: ContentVerdict;
  summary: VerifyContentSummary;
  correctedContent?: string;
}

export interface VerifySignalInput {
  claim: string;
  source?: string;
  brandId?: string;
  webContext?: Record<string, unknown>[];
}

export interface VerifySignalResult {
  signal: SignalVerdict;
  confidence: number;
  recommendation: SignalRecommendation;
  evidence: string;
  flaggedClaims: VerifiedClaim[];
  summary: string;
  fromCache: boolean;
  cachedAt?: string;
}

export interface SignalCacheEntry {
  claim: string;
  fingerprint: string;
  result: VerifySignalResult;
  cachedAt: string;
  expiresAt: string;
}

// --- Fact Memory (cache search) ---

export interface FactMemoryQuery {
  query: string;
  limit?: number; // default 10, max 50
  durability?: Durability;
  minConfidence?: number; // 0-1
}

export type FactMemoryEntrySource = "content" | "signal";

export interface FactMemoryEntry {
  source: FactMemoryEntrySource;
  claim: string;
  fingerprint: string;
  confidence: number;
  durability: Durability;
  status: VerificationStatus | SignalVerdict;
  evidence: string;
  cachedAt: string;
  expiresAt: string;
}

export interface FactMemoryResult {
  query: string;
  results: FactMemoryEntry[];
  total: number; // matches before limit
  scanned: number; // keys scanned (observability)
}

// --- Cost Attribution ---

/** Haiku token usage from a single API call. */
export interface HaikuUsage {
  inputTokens: number;
  outputTokens: number;
}

/** Cost metadata attached to every tool response for billing attribution. */
export interface CostMetadata {
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

// claude-haiku-4-5 pricing (per million tokens)
const HAIKU_INPUT_COST_PER_MTOK = 0.25;
const HAIKU_OUTPUT_COST_PER_MTOK = 1.25;

/** Calculate estimated USD cost from Haiku token usage. */
export function calculateHaikuCost(
  usage: HaikuUsage,
  model: string,
): CostMetadata {
  const estimatedCostUsd =
    (usage.inputTokens / 1_000_000) * HAIKU_INPUT_COST_PER_MTOK +
    (usage.outputTokens / 1_000_000) * HAIKU_OUTPUT_COST_PER_MTOK;
  return {
    model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000, // 6 decimal places
  };
}

/** Sum multiple cost metadata entries into one. */
export function sumCosts(costs: CostMetadata[]): CostMetadata | null {
  if (costs.length === 0) return null;
  const model = costs[0].model;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCostUsd = 0;
  for (const c of costs) {
    inputTokens += c.inputTokens;
    outputTokens += c.outputTokens;
    estimatedCostUsd += c.estimatedCostUsd;
  }
  return {
    model,
    inputTokens,
    outputTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
  };
}

/** Base class for input validation errors — caught by MCP/REST error handlers. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}
