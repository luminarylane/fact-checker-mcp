/**
 * Token-bucket rate limiter for Anthropic API calls.
 *
 * Anthropic Haiku limits (Build tier):
 *   - Requests: 100 per minute
 *   - Input tokens: 400k per minute
 *   - Output tokens: 80k per minute
 *
 * We only gate on request count here — token limits are
 * handled implicitly by keeping maxTokens small (1024).
 *
 * Simple in-memory implementation — no external dependencies.
 */

import logger from "./logger.js";

interface BucketConfig {
  maxTokens: number;
  refillRate: number; // tokens per millisecond
}

class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly maxTokens: number;
  private readonly refillRate: number;

  constructor(config: BucketConfig) {
    this.maxTokens = config.maxTokens;
    this.refillRate = config.refillRate;
    this.tokens = config.maxTokens;
    this.lastRefill = Date.now();
  }

  tryConsume(cost = 1): boolean {
    this.refill();
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }

  msUntilAvailable(cost = 1): number {
    this.refill();
    if (this.tokens >= cost) return 0;
    const deficit = cost - this.tokens;
    return Math.ceil(deficit / this.refillRate);
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    const newTokens = elapsed * this.refillRate;
    this.tokens = Math.min(this.maxTokens, this.tokens + newTokens);
    this.lastRefill = now;
  }
}

const ONE_MINUTE_MS = 60 * 1000;

// Anthropic Haiku: 100 requests/minute (Build tier)
const haikuBucket = new TokenBucket({
  maxTokens: 100,
  refillRate: 100 / ONE_MINUTE_MS,
});

const MAX_WAIT_MS = 60_000;
const MAX_429_RETRIES = 3;

/**
 * Check if a Haiku API call is allowed under rate limits.
 * Uses tryConsume directly — single refill per check.
 */
export function checkRateLimit():
  | { allowed: true }
  | { allowed: false; retryAfterMs: number } {
  if (haikuBucket.tryConsume()) {
    return { allowed: true };
  }
  return { allowed: false, retryAfterMs: haikuBucket.msUntilAvailable() };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for rate limit to clear (up to 60s), then consume the token.
 * Returns { allowed: false, retryAfterMs } if the wait would exceed MAX_WAIT_MS.
 *
 * Note: Not atomic across concurrent callers — multiple callers may sleep
 * the same duration and race for the next token. Callers must check the
 * return value even after a successful wait.
 */
export async function waitForRateLimit(): Promise<
  { allowed: true } | { allowed: false; retryAfterMs: number }
> {
  const result = checkRateLimit();
  if (result.allowed) return result;

  if (result.retryAfterMs > MAX_WAIT_MS) {
    return result;
  }

  logger.error(
    `[rate-limit] Waiting ${Math.ceil(result.retryAfterMs / 1000)}s for Haiku bucket...`,
  );
  await sleep(result.retryAfterMs);
  return checkRateLimit();
}

/**
 * Execute an API call with automatic retry on HTTP 429 from Anthropic.
 */
export async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (e: unknown) {
      const is429 =
        (typeof e === "object" &&
          e !== null &&
          "status" in e &&
          (e as { status: number }).status === 429) ||
        (e instanceof Error &&
          (e.message.includes("429") ||
            e.message.toLowerCase().includes("rate limit")));

      if (!is429 || attempt === MAX_429_RETRIES) throw e;

      const backoffMs = 2000 * Math.pow(2, attempt);
      logger.error(
        `[rate-limit] Anthropic 429 — backing off ${backoffMs / 1000}s (attempt ${attempt + 1}/${MAX_429_RETRIES})...`,
      );
      await sleep(backoffMs);
    }
  }
  throw new Error("Unreachable");
}
