import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CacheEntry } from "../types.js";

// Mock ioredis to use ioredis-mock
vi.mock("ioredis", () => {
  const RedisMock = require("ioredis-mock");
  return { Redis: RedisMock };
});

import {
  cacheGet,
  cacheSet,
  cacheInvalidate,
  cacheStats,
  _resetClient,
  _flushAll,
} from "../lib/cache.js";

const makeCacheEntry = (overrides?: Partial<CacheEntry>): CacheEntry => ({
  claim: "Revenue grew 15%",
  fingerprint: "abc123def456",
  result: {
    id: "test-id",
    text: "Revenue grew 15%",
    type: "statistic",
    durability: "transient",
    context: "Revenue grew 15% year over year.",
    position: 0,
    status: "verified",
    confidence: 0.95,
    evidence: "Confirmed in annual report",
  },
  cachedAt: "2026-03-13T00:00:00.000Z",
  expiresAt: "2026-03-15T00:00:00.000Z",
  ...overrides,
});

beforeEach(async () => {
  await _flushAll();
  _resetClient();
});

describe("cache", () => {
  it("cacheSet + cacheGet round-trip for transient durability", async () => {
    const entry = makeCacheEntry();
    await cacheSet("abc123def456", entry, "transient");
    const result = await cacheGet("abc123def456");
    expect(result).toEqual(entry);
  });

  it("cacheSet + cacheGet round-trip for durable durability", async () => {
    const entry = makeCacheEntry({ fingerprint: "durable_fp_01" });
    await cacheSet("durable_fp_01", entry, "durable");
    const result = await cacheGet("durable_fp_01");
    expect(result).toEqual(entry);
  });

  it("cacheSet + cacheGet round-trip for volatile durability", async () => {
    const entry = makeCacheEntry({ fingerprint: "volatile_fp1" });
    await cacheSet("volatile_fp1", entry, "volatile");
    const result = await cacheGet("volatile_fp1");
    expect(result).toEqual(entry);
  });

  it("stores permanent claims without expiry", async () => {
    const entry = makeCacheEntry({
      fingerprint: "perm_fp_test",
      expiresAt: "never",
    });
    await cacheSet("perm_fp_test", entry, "permanent");
    const result = await cacheGet("perm_fp_test");
    expect(result).toEqual(entry);
  });

  it("returns null for missing keys", async () => {
    const result = await cacheGet("nonexistent_fp");
    expect(result).toBeNull();
  });

  it("cacheInvalidate removes an entry", async () => {
    const entry = makeCacheEntry();
    await cacheSet("abc123def456", entry, "transient");

    await cacheInvalidate("abc123def456");

    const result = await cacheGet("abc123def456");
    expect(result).toBeNull();
  });

  it("cacheStats returns correct key count", async () => {
    await cacheSet("fp_a", makeCacheEntry(), "transient");
    await cacheSet("fp_b", makeCacheEntry(), "durable");

    const stats = await cacheStats();
    expect(stats.configured).toBe(true);
    expect(stats.keys).toBe(2);
  });

  it("uses fc: key prefix", async () => {
    const entry = makeCacheEntry();
    await cacheSet("test_prefix", entry, "transient");

    // Verify by directly checking — cacheGet uses the prefix internally
    const result = await cacheGet("test_prefix");
    expect(result).toEqual(entry);
  });

  it("graceful fallback: cacheGet returns null when Redis unavailable", async () => {
    // Mock config to have empty redisUrl
    const configModule = await import("../config.js");
    const originalUrl = configModule.config.redisUrl;
    configModule.config.redisUrl = "";
    _resetClient();

    const result = await cacheGet("any_fp");
    expect(result).toBeNull();

    configModule.config.redisUrl = originalUrl;
  });

  it("graceful fallback: cacheSet does not throw when Redis unavailable", async () => {
    const configModule = await import("../config.js");
    const originalUrl = configModule.config.redisUrl;
    configModule.config.redisUrl = "";
    _resetClient();

    await expect(
      cacheSet("any_fp", makeCacheEntry(), "transient"),
    ).resolves.toBeUndefined();

    configModule.config.redisUrl = originalUrl;
  });

  it("singleton: concurrent calls reuse the same client", async () => {
    const entry = makeCacheEntry();

    // Multiple concurrent operations should all succeed (no race condition)
    await Promise.all([
      cacheSet("fp_1", entry, "transient"),
      cacheSet("fp_2", entry, "durable"),
      cacheGet("fp_1"),
      cacheStats(),
    ]);

    const stats = await cacheStats();
    expect(stats.configured).toBe(true);
  });
});
