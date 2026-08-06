/**
 * Semantic cache layer for fact-checker results.
 * Uses SPO fingerprints as keys so equivalent claims share a cache entry.
 * Lazy singleton Redis client — same pattern as scraping-cache.ts.
 */

import { Redis } from "ioredis";
import logger from "./logger.js";
import { config } from "../config.js";
import type {
  CacheEntry,
  Durability,
  FactMemoryEntry,
  FactMemoryQuery,
  FactMemoryResult,
  SignalCacheEntry,
  SignalVerdict,
} from "../types.js";
import { ValidationError } from "../types.js";

const KEY_PREFIX = "fc:";
const SIGNAL_KEY_PREFIX = "fs:";

// Lazy singleton — same pattern as src/web/src/lib/services/cache/scraping-cache.ts
let redis: Redis | null = null;

function getRedisClient(): Redis | null {
  if (!redis && config.redisUrl) {
    try {
      redis = new Redis(config.redisUrl, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: false,
      });

      redis.on("error", (err) => {
        logger.warn(`[fact-checker] Redis connection error: ${err.message}`);
      });
    } catch (err) {
      logger.warn(
        `[fact-checker] Failed to initialize Redis client: ${err instanceof Error ? err.message : err}`,
      );
      redis = null;
      return null;
    }
  }
  return redis;
}

/** Generic cache get — retrieves a JSON entry by prefix + fingerprint. */
async function prefixedCacheGet<T>(
  prefix: string,
  fingerprint: string,
): Promise<T | null> {
  const client = getRedisClient();
  if (!client) return null;

  try {
    const raw = await client.get(`${prefix}${fingerprint}`);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (err) {
    logger.warn({ err, fingerprint }, "[fact-checker] Cache read error");
    return null;
  }
}

/** Generic cache set — stores a JSON entry with durability-based TTL. */
async function prefixedCacheSet(
  prefix: string,
  fingerprint: string,
  entry: unknown,
  durability: Durability,
): Promise<void> {
  const client = getRedisClient();
  if (!client) return;

  try {
    const key = `${prefix}${fingerprint}`;
    const value = JSON.stringify(entry);
    const ttl = config.cacheTtl[durability];

    if (ttl === -1) {
      await client.set(key, value);
    } else {
      await client.set(key, value, "EX", ttl);
    }
  } catch (err) {
    logger.warn({ err, fingerprint }, "[fact-checker] Cache write error");
  }
}

/** Retrieve a cached content verification result by SPO fingerprint. */
export async function cacheGet(
  fingerprint: string,
): Promise<CacheEntry | null> {
  return prefixedCacheGet<CacheEntry>(KEY_PREFIX, fingerprint);
}

/** Store a content verification result keyed by SPO fingerprint with durability-based TTL. */
export async function cacheSet(
  fingerprint: string,
  entry: CacheEntry,
  durability: Durability,
): Promise<void> {
  return prefixedCacheSet(KEY_PREFIX, fingerprint, entry, durability);
}

/** Retrieve a cached signal verification result by fingerprint. */
export async function signalCacheGet(
  fingerprint: string,
): Promise<SignalCacheEntry | null> {
  return prefixedCacheGet<SignalCacheEntry>(SIGNAL_KEY_PREFIX, fingerprint);
}

/** Store a signal verification result keyed by fingerprint with durability-based TTL. */
export async function signalCacheSet(
  fingerprint: string,
  entry: SignalCacheEntry,
  durability: Durability,
): Promise<void> {
  return prefixedCacheSet(SIGNAL_KEY_PREFIX, fingerprint, entry, durability);
}

/** Remove a cached entry by fingerprint. */
export async function cacheInvalidate(fingerprint: string): Promise<void> {
  const client = getRedisClient();
  if (!client) return;

  try {
    await client.del(`${KEY_PREFIX}${fingerprint}`);
  } catch (err) {
    logger.warn(
      { err, fingerprint },
      "[fact-checker] Cache invalidation error",
    );
  }
}

/** Return cache statistics for monitoring. */
export async function cacheStats(): Promise<{
  configured: boolean;
  keys?: number;
  error?: string;
}> {
  const client = getRedisClient();
  if (!client) return { configured: false };

  try {
    const keys = await client.keys(`${KEY_PREFIX}*`);
    return { configured: true, keys: keys.length };
  } catch (err) {
    return {
      configured: true,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/** Infer durability from signal verdict (same logic as verify-signal cache write). */
function signalDurability(verdict: SignalVerdict): Durability {
  return verdict === "verified" ? "durable" : "transient";
}

/** Search cached fact-checker entries by keyword matching on claim text. */
export async function searchFacts(
  query: FactMemoryQuery,
): Promise<FactMemoryResult> {
  if (!query.query || !query.query.trim()) {
    throw new ValidationError("Query must not be empty");
  }

  const client = getRedisClient();
  if (!client) {
    return { query: query.query, results: [], total: 0, scanned: 0 };
  }

  const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);
  const keywords = query.query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (keywords.length === 0) {
    throw new ValidationError(
      "Query must contain at least one keyword (2+ characters)",
    );
  }

  try {
    // Fetch all keys for both prefixes
    const [contentKeys, signalKeys] = await Promise.all([
      client.keys(`${KEY_PREFIX}*`),
      client.keys(`${SIGNAL_KEY_PREFIX}*`),
    ]);

    const allKeys = [...contentKeys, ...signalKeys];
    const scanned = allKeys.length;

    if (allKeys.length === 0) {
      return { query: query.query, results: [], total: 0, scanned: 0 };
    }

    // Pipeline GET calls for performance
    const pipeline = client.pipeline();
    for (const key of allKeys) {
      pipeline.get(key);
    }
    const rawResults = await pipeline.exec();
    if (!rawResults) {
      return { query: query.query, results: [], total: 0, scanned };
    }

    // Parse and filter entries
    const scored: { entry: FactMemoryEntry; score: number }[] = [];

    for (let i = 0; i < allKeys.length; i++) {
      const [err, raw] = rawResults[i] ?? [];
      if (err || !raw || typeof raw !== "string") continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr) {
        logger.warn(
          `[fact-checker] Skipping unparseable cache entry: ${allKeys[i]}`,
        );
        continue;
      }

      const key = allKeys[i];
      const isSignal = key.startsWith(SIGNAL_KEY_PREFIX);
      let entry: FactMemoryEntry;

      if (isSignal) {
        const s = parsed as SignalCacheEntry;
        if (!s.claim || !s.result) continue;
        entry = {
          source: "signal",
          claim: s.claim,
          fingerprint: s.fingerprint,
          confidence: s.result.confidence,
          durability: signalDurability(s.result.signal),
          status: s.result.signal,
          evidence: s.result.evidence,
          cachedAt: s.cachedAt,
          expiresAt: s.expiresAt,
        };
      } else {
        const c = parsed as CacheEntry;
        if (!c.claim || !c.result) continue;
        entry = {
          source: "content",
          claim: c.claim,
          fingerprint: c.fingerprint,
          confidence: c.result.confidence,
          durability: c.result.durability,
          status: c.result.status,
          evidence: c.result.evidence,
          cachedAt: c.cachedAt,
          expiresAt: c.expiresAt,
        };
      }

      // Durability filter
      if (query.durability && entry.durability !== query.durability) continue;
      // Confidence filter
      if (
        query.minConfidence !== undefined &&
        entry.confidence < query.minConfidence
      )
        continue;

      // Keyword match (case-insensitive, any keyword matches)
      const claimLower = entry.claim.toLowerCase();
      const matchedCount = keywords.filter((kw) =>
        claimLower.includes(kw),
      ).length;
      if (matchedCount === 0) continue;

      const score = matchedCount / keywords.length;
      scored.push({ entry, score });
    }

    // Sort by score desc, then cachedAt desc
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.entry.cachedAt.localeCompare(a.entry.cachedAt);
    });

    const total = scored.length;
    const results = scored.slice(0, limit).map((s) => s.entry);

    return { query: query.query, results, total, scanned };
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    logger.warn({ err }, "[fact-checker] searchFacts error");
    return { query: query.query, results: [], total: 0, scanned: 0 };
  }
}

/** Exposed for testing — resets the singleton Redis client. */
export function _resetClient(): void {
  redis = null;
}

/** Exposed for testing — flushes all keys from the connected Redis. */
export async function _flushAll(): Promise<void> {
  const client = getRedisClient();
  if (client) await client.flushall();
}
