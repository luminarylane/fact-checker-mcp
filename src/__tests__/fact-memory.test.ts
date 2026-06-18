import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CacheEntry, Durability, SignalCacheEntry } from "../types.js";

// Mock ioredis to use ioredis-mock
vi.mock("ioredis", () => {
  const RedisMock = require("ioredis-mock");
  return { Redis: RedisMock };
});

import {
  cacheSet,
  signalCacheSet,
  searchFacts,
  _resetClient,
  _flushAll,
} from "../lib/cache.js";
import { ValidationError } from "../types.js";

// --- Test data factories ---

const makeContentEntry = (
  claim: string,
  overrides?: Partial<CacheEntry>,
): CacheEntry => ({
  claim,
  fingerprint: `fp-${claim.slice(0, 8).replace(/\s/g, "")}`,
  result: {
    id: "test-id",
    text: claim,
    type: "statistic",
    durability: "durable",
    context: claim,
    position: 0,
    status: "verified",
    confidence: 0.9,
    evidence: "Confirmed in annual report",
  },
  cachedAt: "2026-03-13T00:00:00.000Z",
  expiresAt: "2026-03-15T00:00:00.000Z",
  ...overrides,
});

const makeSignalEntry = (
  claim: string,
  overrides?: Partial<SignalCacheEntry>,
): SignalCacheEntry => ({
  claim,
  fingerprint: `fp-sig-${claim.slice(0, 8).replace(/\s/g, "")}`,
  result: {
    signal: "verified",
    confidence: 0.88,
    recommendation: "safe_to_act",
    evidence: "Confirmed by Reuters",
    flaggedClaims: [],
    summary: `Signal "${claim.slice(0, 20)}..." verified`,
    fromCache: false,
  },
  cachedAt: "2026-03-13T01:00:00.000Z",
  expiresAt: "2026-03-14T01:00:00.000Z",
  ...overrides,
});

/** Seed a content entry using the cache module's own cacheSet. */
async function seedContent(entry: CacheEntry) {
  await cacheSet(entry.fingerprint, entry, entry.result.durability);
}

/** Seed a signal entry using the cache module's own signalCacheSet. */
async function seedSignal(
  entry: SignalCacheEntry,
  durability: Durability = "durable",
) {
  await signalCacheSet(entry.fingerprint, entry, durability);
}

beforeEach(async () => {
  _resetClient();
  await _flushAll();
});

describe("searchFacts", () => {
  it("returns matching content entries (source: content)", async () => {
    const entry = makeContentEntry("Apple revenue grew 15% in Q4 2025");
    await seedContent(entry);

    const result = await searchFacts({ query: "apple revenue" });

    expect(result.results).toHaveLength(1);
    expect(result.results[0].source).toBe("content");
    expect(result.results[0].claim).toBe("Apple revenue grew 15% in Q4 2025");
    expect(result.results[0].status).toBe("verified");
  });

  it("returns matching signal entries (source: signal)", async () => {
    const entry = makeSignalEntry("Tesla stock price reached $300");
    await seedSignal(entry);

    const result = await searchFacts({ query: "tesla stock" });

    expect(result.results).toHaveLength(1);
    expect(result.results[0].source).toBe("signal");
    expect(result.results[0].claim).toBe("Tesla stock price reached $300");
  });

  it("searches across both fc: and fs: prefixes", async () => {
    const content = makeContentEntry("Google revenue increased 20%");
    const signal = makeSignalEntry("Google launched new AI product");
    await seedContent(content);
    await seedSignal(signal);

    const result = await searchFacts({ query: "google" });

    expect(result.results).toHaveLength(2);
    const sources = result.results.map((r) => r.source).sort();
    expect(sources).toEqual(["content", "signal"]);
  });

  it("filters by durability", async () => {
    const durable = makeContentEntry("Apple is worth $3T");
    const transient = makeContentEntry("Apple stock up today", {
      fingerprint: "fp-transient",
      result: {
        id: "t-id",
        text: "Apple stock up today",
        type: "market_assertion",
        durability: "transient",
        context: "Apple stock up today",
        position: 0,
        status: "verified",
        confidence: 0.7,
        evidence: "Market data",
      },
    });
    await seedContent(durable);
    await seedContent(transient);

    const result = await searchFacts({
      query: "apple",
      durability: "durable",
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0].durability).toBe("durable");
  });

  it("filters by minConfidence", async () => {
    const high = makeContentEntry("Microsoft revenue $56B", {
      fingerprint: "fp-high",
      result: {
        id: "h-id",
        text: "Microsoft revenue $56B",
        type: "statistic",
        durability: "durable",
        context: "",
        position: 0,
        status: "verified",
        confidence: 0.95,
        evidence: "SEC filing",
      },
    });
    const low = makeContentEntry("Microsoft expanding to Mars", {
      fingerprint: "fp-low",
      result: {
        id: "l-id",
        text: "Microsoft expanding to Mars",
        type: "company_fact",
        durability: "transient",
        context: "",
        position: 0,
        status: "unverifiable",
        confidence: 0.3,
        evidence: "Rumor only",
      },
    });
    await seedContent(high);
    await seedContent(low);

    const result = await searchFacts({
      query: "microsoft",
      minConfidence: 0.8,
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0].confidence).toBe(0.95);
  });

  it("respects limit", async () => {
    const entries = Array.from({ length: 5 }, (_, i) =>
      makeContentEntry(`Apple fact number ${i}`, {
        fingerprint: `fp-limit-${i}`,
      }),
    );
    for (const e of entries) {
      await seedContent(e);
    }

    const result = await searchFacts({ query: "apple", limit: 2 });

    expect(result.results).toHaveLength(2);
    expect(result.total).toBe(5);
  });

  it("sorts by relevance then recency", async () => {
    const bothKeywords = makeContentEntry("Apple revenue grew strongly", {
      fingerprint: "fp-both",
      cachedAt: "2026-03-12T00:00:00.000Z",
    });
    const oneKeyword = makeContentEntry("Apple stock is volatile", {
      fingerprint: "fp-one",
      cachedAt: "2026-03-13T00:00:00.000Z",
    });
    await seedContent(bothKeywords);
    await seedContent(oneKeyword);

    const result = await searchFacts({ query: "apple revenue" });

    // "apple revenue" matches 2/2 keywords for bothKeywords, 1/2 for oneKeyword
    expect(result.results).toHaveLength(2);
    expect(result.results[0].fingerprint).toBe("fp-both");
    expect(result.results[1].fingerprint).toBe("fp-one");
  });

  it("returns empty for no matches", async () => {
    const entry = makeContentEntry("Apple revenue grew 15%");
    await seedContent(entry);

    const result = await searchFacts({ query: "samsung" });

    expect(result.results).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it("case-insensitive matching", async () => {
    const entry = makeContentEntry("APPLE Revenue Grew 15%");
    await seedContent(entry);

    const result = await searchFacts({ query: "apple revenue" });

    expect(result.results).toHaveLength(1);
  });

  it("throws ValidationError for empty query", async () => {
    await expect(searchFacts({ query: "" })).rejects.toThrow(ValidationError);
    await expect(searchFacts({ query: "   " })).rejects.toThrow(
      ValidationError,
    );
  });

  it("returns correct total and scanned counts", async () => {
    const matching = makeContentEntry("Apple revenue $94B", {
      fingerprint: "fp-match",
    });
    const notMatching = makeContentEntry("Google cloud growth", {
      fingerprint: "fp-nomatch",
    });
    await seedContent(matching);
    await seedContent(notMatching);

    const result = await searchFacts({ query: "apple" });

    expect(result.total).toBe(1);
    expect(result.scanned).toBe(2);
  });

  it("graceful fallback when Redis unavailable", async () => {
    const configModule = await import("../config.js");
    const originalUrl = configModule.config.redisUrl;
    configModule.config.redisUrl = "";
    _resetClient();

    const result = await searchFacts({ query: "apple" });

    expect(result.results).toHaveLength(0);
    expect(result.total).toBe(0);
    expect(result.scanned).toBe(0);

    configModule.config.redisUrl = originalUrl;
  });

  it("infers durability for signal entries (verified → durable, others → transient)", async () => {
    const verified = makeSignalEntry("Apple reported $94B", {
      fingerprint: "fp-sig-v",
      result: {
        signal: "verified",
        confidence: 0.95,
        recommendation: "safe_to_act",
        evidence: "Confirmed",
        flaggedClaims: [],
        summary: "Verified",
        fromCache: false,
      },
    });
    const uncertain = makeSignalEntry("Apple might acquire startup", {
      fingerprint: "fp-sig-u",
      result: {
        signal: "uncertain",
        confidence: 0.5,
        recommendation: "needs_human_review",
        evidence: "Unclear",
        flaggedClaims: [],
        summary: "Uncertain",
        fromCache: false,
      },
    });
    await seedSignal(verified);
    await seedSignal(uncertain, "transient");

    const result = await searchFacts({ query: "apple" });

    const verifiedEntry = result.results.find(
      (r) => r.fingerprint === "fp-sig-v",
    );
    const uncertainEntry = result.results.find(
      (r) => r.fingerprint === "fp-sig-u",
    );
    expect(verifiedEntry?.durability).toBe("durable");
    expect(uncertainEntry?.durability).toBe("transient");
  });
});
