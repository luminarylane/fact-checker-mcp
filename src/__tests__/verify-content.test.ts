import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../lib/haiku.js", () => ({
  callHaiku: vi.fn(),
}));

vi.mock("../lib/fingerprint.js", () => ({
  fingerprintClaim: vi.fn(),
}));

vi.mock("../lib/cache.js", () => ({
  cacheGet: vi.fn(),
  cacheSet: vi.fn(),
}));

vi.mock("../services/extract.js", () => ({
  extractClaims: vi.fn(),
}));

import { callHaiku } from "../lib/haiku.js";
import { fingerprintClaim } from "../lib/fingerprint.js";
import { cacheGet, cacheSet } from "../lib/cache.js";
import { extractClaims } from "../services/extract.js";
import {
  verifyContent,
  ContentValidationError,
} from "../services/verify-content.js";
import type { Claim, CacheEntry, VerifiedClaim } from "../types.js";

const mockCallHaiku = vi.mocked(callHaiku);
const mockFingerprintClaim = vi.mocked(fingerprintClaim);
const mockCacheGet = vi.mocked(cacheGet);
const mockCacheSet = vi.mocked(cacheSet);
const mockExtractClaims = vi.mocked(extractClaims);

/** Wrap a value in the CallHaikuResult shape. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function haikuResult(data: any) {
  return {
    data,
    usage: { inputTokens: 150, outputTokens: 80 },
    model: "claude-haiku-4-5-20251001",
  };
}

/** Default cost metadata for mocked extractClaims results. */
const MOCK_COST = {
  model: "claude-haiku-4-5-20251001",
  inputTokens: 200,
  outputTokens: 100,
  estimatedCostUsd: 0.000175,
};

function makeClaim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "abc123",
    text: "Our platform serves 10,000 users",
    type: "statistic",
    durability: "transient",
    context: "Our platform serves 10,000 users across 50 countries.",
    position: 0,
    ...overrides,
  };
}

beforeEach(() => {
  mockCallHaiku.mockReset();
  mockFingerprintClaim.mockReset();
  mockCacheGet.mockReset();
  mockCacheSet.mockReset();
  mockExtractClaims.mockReset();
});

describe("verifyContent", () => {
  it("returns publish verdict when all claims are verified", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-abc");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "verified",
        confidence: 0.95,
        evidence: "Confirmed by multiple sources",
      }),
    );

    const result = await verifyContent({
      content: "Our platform serves 10,000 users",
    });

    expect(result.verdict).toBe("publish");
    expect(result.claims).toHaveLength(1);
    expect(result.claims[0].status).toBe("verified");
    expect(result.correctedContent).toBeUndefined();
    expect(result.summary.verified).toBe(1);
    expect(result.summary.flagged).toBe(0);
  });

  it("uses cache hit and skips Haiku call", async () => {
    const claim = makeClaim({ id: "current-id", position: 42 });
    const cachedResult: VerifiedClaim = {
      ...makeClaim({ id: "old-cached-id", position: 0 }),
      status: "verified",
      confidence: 0.9,
      evidence: "Previously verified",
    };
    const cacheEntry: CacheEntry = {
      claim: claim.text,
      fingerprint: "fp-cached",
      result: cachedResult,
      cachedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    };

    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-cached");
    mockCacheGet.mockResolvedValueOnce(cacheEntry);

    const result = await verifyContent({
      content: "Our platform serves 10,000 users",
    });

    expect(mockCallHaiku).not.toHaveBeenCalled();
    expect(result.summary.cached).toBe(1);
    expect(result.claims[0].status).toBe("verified");
    // Verify current claim metadata is used, not stale cached metadata
    expect(result.claims[0].id).toBe("current-id");
    expect(result.claims[0].position).toBe(42);
  });

  it("returns block verdict with correctedContent when claim is refuted", async () => {
    const claim = makeClaim({ text: "We have 50,000 customers" });
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-refuted");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "refuted",
        confidence: 0.85,
        evidence: "Company reports show 10,000 customers",
        correctedText: "We have 10,000 customers",
      }),
    );

    const result = await verifyContent({
      content: "We have 50,000 customers worldwide.",
    });

    expect(result.verdict).toBe("block");
    expect(result.correctedContent).toBe("We have 10,000 customers worldwide.");
    expect(result.summary.flagged).toBe(1);
  });

  it("returns revise verdict when claim is unverifiable", async () => {
    const claim = makeClaim({ text: "Industry growth is 200%" });
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-unverif");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "unverifiable",
        confidence: 0.3,
        evidence: "No sources found to confirm or deny",
      }),
    );

    const result = await verifyContent({ content: "Industry growth is 200%" });

    expect(result.verdict).toBe("revise");
    expect(result.summary.unverifiable).toBe(1);
  });

  it("block takes priority over revise when both refuted and unverifiable", async () => {
    const claim1 = makeClaim({ id: "c1", text: "Claim one is false" });
    const claim2 = makeClaim({ id: "c2", text: "Claim two is unknown" });

    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim1, claim2],
      summary: { total: 2, byType: { statistic: 2 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim
      .mockResolvedValueOnce("fp-1")
      .mockResolvedValueOnce("fp-2");
    mockCacheGet.mockResolvedValue(null);
    mockCallHaiku
      .mockResolvedValueOnce(
        haikuResult({
          status: "refuted",
          confidence: 0.9,
          evidence: "Debunked",
          correctedText: "Claim one is true",
        }),
      )
      .mockResolvedValueOnce(
        haikuResult({
          status: "unverifiable",
          confidence: 0.2,
          evidence: "No sources",
        }),
      );

    const result = await verifyContent({
      content: "Claim one is false. Claim two is unknown.",
    });

    expect(result.verdict).toBe("block");
  });

  it("throws ContentValidationError on empty content", async () => {
    await expect(verifyContent({ content: "" })).rejects.toThrow(
      ContentValidationError,
    );
    await expect(verifyContent({ content: "   " })).rejects.toThrow(
      "Content must not be empty",
    );
  });

  it("throws ContentValidationError on invalid maxClaims", async () => {
    await expect(
      verifyContent({ content: "test", maxClaims: 0 }),
    ).rejects.toThrow(ContentValidationError);
    await expect(
      verifyContent({ content: "test", maxClaims: -1 }),
    ).rejects.toThrow("maxClaims must be a positive integer");
    await expect(
      verifyContent({ content: "test", maxClaims: 1.5 }),
    ).rejects.toThrow("maxClaims must be a positive integer");
  });

  it("rejects Haiku response with non-string correctedText", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-bad-ct");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "refuted",
        confidence: 0.8,
        evidence: "Wrong",
        correctedText: 42, // non-string — should be rejected
      }),
    );

    const result = await verifyContent({ content: "Some claim" });

    // allSettled catches the validation error, claim degrades to unverifiable
    expect(result.claims[0].status).toBe("unverifiable");
    expect(result.claims[0].evidence).toContain(
      "Invalid verification response",
    );
  });

  it("wraps webContext with EXTCONTENT markers in Haiku call", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-web");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "verified",
        confidence: 0.9,
        evidence: "Confirmed by web context",
      }),
    );

    await verifyContent({
      content: "Our platform serves 10,000 users",
      webContext: [{ url: "https://example.com", text: "10k users confirmed" }],
    });

    const userMessage = mockCallHaiku.mock.calls[0][1];
    expect(userMessage).toContain("EXTCONTENT_");
    expect(userMessage).toContain("web-context-0");
    expect(userMessage).toContain("10k users confirmed");
  });

  it("includes brandData in Haiku user message", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-brand");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "verified",
        confidence: 0.95,
        evidence: "Matches brand data",
      }),
    );

    await verifyContent({
      content: "Our platform serves 10,000 users",
      brandData: { userCount: 10000, name: "Acme" },
    });

    const userMessage = mockCallHaiku.mock.calls[0][1];
    expect(userMessage).toContain("brand-data");
    expect(userMessage).toContain("10000");
    expect(userMessage).toContain("Acme");
  });

  it("replaces flagged claim text in correctedContent", async () => {
    const claim1 = makeClaim({ id: "c1", text: "revenue was $5B" });
    const claim2 = makeClaim({
      id: "c2",
      text: "founded in 2015",
      type: "company_fact",
      durability: "permanent",
    });

    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim1, claim2],
      summary: { total: 2, byType: { statistic: 1, company_fact: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim
      .mockResolvedValueOnce("fp-rev")
      .mockResolvedValueOnce("fp-ok");
    mockCacheGet.mockResolvedValue(null);
    mockCallHaiku
      .mockResolvedValueOnce(
        haikuResult({
          status: "partially_verified",
          confidence: 0.5,
          evidence: "Revenue was actually $3B",
          correctedText: "revenue was $3B",
        }),
      )
      .mockResolvedValueOnce(
        haikuResult({
          status: "verified",
          confidence: 0.95,
          evidence: "Confirmed founding year",
        }),
      );

    const result = await verifyContent({
      content: "Our revenue was $5B and we were founded in 2015.",
    });

    expect(result.correctedContent).toBe(
      "Our revenue was $3B and we were founded in 2015.",
    );
  });

  it("returns publish with empty summary when no claims found", async () => {
    mockExtractClaims.mockResolvedValueOnce({
      claims: [],
      summary: { total: 0, byType: {} },
      _cost: MOCK_COST,
    });

    const result = await verifyContent({ content: "Hello, how are you?" });

    expect(result.verdict).toBe("publish");
    expect(result.claims).toEqual([]);
    expect(result.summary).toEqual({
      total: 0,
      verified: 0,
      unverifiable: 0,
      flagged: 0,
      cached: 0,
    });
    expect(mockCallHaiku).not.toHaveBeenCalled();
  });

  it("treats failed claims as unverifiable instead of crashing the batch", async () => {
    const claim1 = makeClaim({ id: "c1", text: "Good claim" });
    const claim2 = makeClaim({ id: "c2", text: "Bad claim" });

    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim1, claim2],
      summary: { total: 2, byType: { statistic: 2 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim
      .mockResolvedValueOnce("fp-good")
      .mockRejectedValueOnce(new Error("Invalid SPO triple"));
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "verified",
        confidence: 0.9,
        evidence: "Confirmed",
      }),
    );

    const result = await verifyContent({
      content: "Good claim. Bad claim.",
    });

    expect(result.claims).toHaveLength(2);
    expect(result.claims[0].status).toBe("verified");
    expect(result.claims[1].status).toBe("unverifiable");
    expect(result.claims[1].evidence).toContain("Invalid SPO triple");
    expect(result.verdict).toBe("revise");
  });

  it("clamps confidence to 0-1 range", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-conf");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "verified",
        confidence: 1.5,
        evidence: "Over-confident",
      }),
    );

    const result = await verifyContent({ content: "Some claim" });

    expect(result.claims[0].confidence).toBe(1);
  });

  it("defaults NaN confidence to 0", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-nan");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "verified",
        confidence: "not a number",
        evidence: "Bad confidence value",
      }),
    );

    const result = await verifyContent({ content: "Some claim" });

    expect(result.claims[0].confidence).toBe(0);
  });

  it("caps claims to default maxClaims (20) when not specified", async () => {
    const claims = Array.from({ length: 25 }, (_, i) =>
      makeClaim({ id: `c${i}`, text: `Claim number ${i}` }),
    );
    mockExtractClaims.mockResolvedValueOnce({
      claims,
      summary: { total: 25, byType: { statistic: 25 } },
      _cost: MOCK_COST,
    });
    // Only 20 claims should be processed
    for (let i = 0; i < 20; i++) {
      mockFingerprintClaim.mockResolvedValueOnce(`fp-${i}`);
      mockCacheGet.mockResolvedValueOnce(null);
      mockCallHaiku.mockResolvedValueOnce(
        haikuResult({
          status: "verified",
          confidence: 0.9,
          evidence: "OK",
        }),
      );
    }

    const result = await verifyContent({ content: "Many claims here" });

    expect(result.claims).toHaveLength(20);
    expect(result.summary.total).toBe(20);
    expect(mockCallHaiku).toHaveBeenCalledTimes(20);
  });

  it("allows overriding maxClaims to process more claims", async () => {
    const claims = Array.from({ length: 5 }, (_, i) =>
      makeClaim({ id: `c${i}`, text: `Claim ${i}` }),
    );
    mockExtractClaims.mockResolvedValueOnce({
      claims,
      summary: { total: 5, byType: { statistic: 5 } },
      _cost: MOCK_COST,
    });
    for (let i = 0; i < 5; i++) {
      mockFingerprintClaim.mockResolvedValueOnce(`fp-${i}`);
      mockCacheGet.mockResolvedValueOnce(null);
      mockCallHaiku.mockResolvedValueOnce(
        haikuResult({
          status: "verified",
          confidence: 0.9,
          evidence: "OK",
        }),
      );
    }

    const result = await verifyContent({
      content: "Five claims",
      maxClaims: 50,
    });

    expect(result.claims).toHaveLength(5);
    expect(mockCallHaiku).toHaveBeenCalledTimes(5);
  });

  it("respects custom maxClaims lower than default", async () => {
    const claims = Array.from({ length: 10 }, (_, i) =>
      makeClaim({ id: `c${i}`, text: `Claim ${i}` }),
    );
    mockExtractClaims.mockResolvedValueOnce({
      claims,
      summary: { total: 10, byType: { statistic: 10 } },
      _cost: MOCK_COST,
    });
    for (let i = 0; i < 3; i++) {
      mockFingerprintClaim.mockResolvedValueOnce(`fp-${i}`);
      mockCacheGet.mockResolvedValueOnce(null);
      mockCallHaiku.mockResolvedValueOnce(
        haikuResult({
          status: "verified",
          confidence: 0.9,
          evidence: "OK",
        }),
      );
    }

    const result = await verifyContent({
      content: "Ten claims but cap at 3",
      maxClaims: 3,
    });

    expect(result.claims).toHaveLength(3);
    expect(result.summary.total).toBe(3);
    expect(mockCallHaiku).toHaveBeenCalledTimes(3);
  });

  it("returns partially_verified as revise with flagged count", async () => {
    const claim = makeClaim();
    mockExtractClaims.mockResolvedValueOnce({
      claims: [claim],
      summary: { total: 1, byType: { statistic: 1 } },
      _cost: MOCK_COST,
    });
    mockFingerprintClaim.mockResolvedValueOnce("fp-partial");
    mockCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        status: "partially_verified",
        confidence: 0.5,
        evidence: "Single source only",
        correctedText: "Corrected claim",
      }),
    );

    const result = await verifyContent({ content: "Some claim" });

    expect(result.verdict).toBe("revise");
    expect(result.summary.flagged).toBe(1);
    expect(result.summary.verified).toBe(0);
  });
});
