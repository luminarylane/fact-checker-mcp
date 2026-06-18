import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../lib/haiku.js", () => ({
  callHaiku: vi.fn(),
}));

vi.mock("../lib/fingerprint.js", () => ({
  fingerprintClaim: vi.fn(),
}));

vi.mock("../lib/cache.js", () => ({
  signalCacheGet: vi.fn(),
  signalCacheSet: vi.fn(),
}));

import { callHaiku } from "../lib/haiku.js";
import { fingerprintClaim } from "../lib/fingerprint.js";
import { signalCacheGet, signalCacheSet } from "../lib/cache.js";
import {
  verifySignal,
  SignalValidationError,
} from "../services/verify-signal.js";
import type { SignalCacheEntry, VerifySignalResult } from "../types.js";

const mockCallHaiku = vi.mocked(callHaiku);
const mockFingerprintClaim = vi.mocked(fingerprintClaim);
const mockSignalCacheGet = vi.mocked(signalCacheGet);
const mockSignalCacheSet = vi.mocked(signalCacheSet);

/** Wrap a value in the CallHaikuResult shape. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function haikuResult(data: any) {
  return {
    data,
    usage: { inputTokens: 150, outputTokens: 80 },
    model: "claude-haiku-4-5-20251001",
  };
}

beforeEach(() => {
  mockCallHaiku.mockReset();
  mockFingerprintClaim.mockReset();
  mockSignalCacheGet.mockReset();
  mockSignalCacheSet.mockReset();
});

describe("verifySignal", () => {
  it("returns verified signal with safe_to_act and fromCache false", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-sig-1");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "verified",
        confidence: 0.95,
        recommendation: "safe_to_act",
        evidence: "Confirmed by SEC filing and Reuters",
      }),
    );

    const result = await verifySignal({
      claim: "Apple reported $94B revenue in Q1 2024",
    });

    expect(result.signal).toBe("verified");
    expect(result.confidence).toBe(0.95);
    expect(result.recommendation).toBe("safe_to_act");
    expect(result.fromCache).toBe(false);
    expect(result.cachedAt).toBeUndefined();
    expect(result.flaggedClaims).toEqual([]);
  });

  it("returns cached result with fromCache true and cachedAt set", async () => {
    const cachedResult: VerifySignalResult = {
      signal: "verified",
      confidence: 0.92,
      recommendation: "safe_to_act",
      evidence: "Previously confirmed",
      flaggedClaims: [],
      summary:
        'Signal "Apple reported..." assessed as verified (confidence: 0.92)',
      fromCache: false,
    };
    const cacheEntry: SignalCacheEntry = {
      claim: "Apple reported $94B revenue in Q1 2024",
      fingerprint: "fp-cached",
      result: cachedResult,
      cachedAt: "2026-03-13T10:00:00.000Z",
      expiresAt: "2026-03-14T10:00:00.000Z",
    };

    mockFingerprintClaim.mockResolvedValueOnce("fp-cached");
    mockSignalCacheGet.mockResolvedValueOnce(cacheEntry);

    const result = await verifySignal({
      claim: "Apple reported $94B revenue in Q1 2024",
    });

    expect(mockCallHaiku).not.toHaveBeenCalled();
    expect(result.fromCache).toBe(true);
    expect(result.cachedAt).toBe("2026-03-13T10:00:00.000Z");
    expect(result.signal).toBe("verified");
  });

  it("returns likely_true with proceed_with_caution", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-lt");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "likely_true",
        confidence: 0.75,
        recommendation: "proceed_with_caution",
        evidence: "One credible source supports this",
      }),
    );

    const result = await verifySignal({ claim: "Company X raised $50M" });

    expect(result.signal).toBe("likely_true");
    expect(result.recommendation).toBe("proceed_with_caution");
  });

  it("returns uncertain with needs_human_review", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-unc");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "uncertain",
        confidence: 0.5,
        recommendation: "needs_human_review",
        evidence: "Insufficient evidence",
      }),
    );

    const result = await verifySignal({ claim: "Startup Y pivoted to AI" });

    expect(result.signal).toBe("uncertain");
    expect(result.recommendation).toBe("needs_human_review");
  });

  it("returns likely_false with do_not_act", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-lf");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "likely_false",
        confidence: 0.3,
        recommendation: "do_not_act",
        evidence: "Sources suggest otherwise",
      }),
    );

    const result = await verifySignal({
      claim: "Company Z went bankrupt",
    });

    expect(result.signal).toBe("likely_false");
    expect(result.recommendation).toBe("do_not_act");
  });

  it("returns contradicted with do_not_act", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-contra");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "contradicted",
        confidence: 0.1,
        recommendation: "do_not_act",
        evidence: "Multiple sources directly contradict this claim",
      }),
    );

    const result = await verifySignal({
      claim: "Tesla stock hit $2000",
    });

    expect(result.signal).toBe("contradicted");
    expect(result.recommendation).toBe("do_not_act");
  });

  it("throws SignalValidationError on empty claim", async () => {
    await expect(verifySignal({ claim: "" })).rejects.toThrow(
      SignalValidationError,
    );
    await expect(verifySignal({ claim: "" })).rejects.toThrow(
      "Claim must not be empty",
    );
  });

  it("throws SignalValidationError on whitespace-only claim", async () => {
    await expect(verifySignal({ claim: "   " })).rejects.toThrow(
      SignalValidationError,
    );
  });

  it("wraps webContext with EXTCONTENT markers in Haiku call", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-web");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "verified",
        confidence: 0.9,
        recommendation: "safe_to_act",
        evidence: "Confirmed by web context",
      }),
    );

    await verifySignal({
      claim: "Apple reported $94B revenue",
      webContext: [
        { url: "https://reuters.com", text: "$94B revenue confirmed" },
      ],
    });

    const userMessage = mockCallHaiku.mock.calls[0][1];
    expect(userMessage).toContain("EXTCONTENT_");
    expect(userMessage).toContain("web-context-0");
    expect(userMessage).toContain("$94B revenue confirmed");
  });

  it("includes brandId in Haiku message without EXTCONTENT wrapping", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-brand");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "verified",
        confidence: 0.9,
        recommendation: "safe_to_act",
        evidence: "Confirmed",
      }),
    );

    await verifySignal({
      claim: "Apple reported $94B revenue",
      brandId: "brand-123",
    });

    const userMessage = mockCallHaiku.mock.calls[0][1];
    expect(userMessage).toContain("Brand ID: brand-123");
    // brandId should NOT be wrapped in EXTCONTENT markers
    expect(userMessage).not.toMatch(/EXTCONTENT_.*brand-123/);
  });

  it("includes source in Haiku message", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-src");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "likely_true",
        confidence: 0.8,
        recommendation: "proceed_with_caution",
        evidence: "Source noted",
      }),
    );

    await verifySignal({
      claim: "Company X raised $50M",
      source: "TechCrunch RSS feed",
    });

    const userMessage = mockCallHaiku.mock.calls[0][1];
    expect(userMessage).toContain("EXTCONTENT_");
    expect(userMessage).toContain("signal-source");
    expect(userMessage).toContain("TechCrunch RSS feed");
  });

  it("throws on invalid Haiku response (bad signal value)", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-bad");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "maybe",
        confidence: 0.5,
        recommendation: "safe_to_act",
        evidence: "Bad verdict",
      }),
    );

    await expect(verifySignal({ claim: "Some claim" })).rejects.toThrow(
      "Invalid signal verification response",
    );
  });

  it("throws on invalid Haiku response (bad recommendation value)", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-bad-rec");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "verified",
        confidence: 0.9,
        recommendation: "go_for_it",
        evidence: "Bad recommendation",
      }),
    );

    await expect(verifySignal({ claim: "Some claim" })).rejects.toThrow(
      "Invalid signal verification response",
    );
  });

  it("clamps confidence to 0-1 range", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-conf");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "verified",
        confidence: 1.5,
        recommendation: "safe_to_act",
        evidence: "Over-confident",
      }),
    );

    const result = await verifySignal({ claim: "Some claim" });

    expect(result.confidence).toBe(1);
  });

  it("sets cache durability to durable for verified signals", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-dur-v");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "verified",
        confidence: 0.95,
        recommendation: "safe_to_act",
        evidence: "Confirmed",
      }),
    );

    await verifySignal({ claim: "Some verified claim" });

    expect(mockSignalCacheSet).toHaveBeenCalledWith(
      "fp-dur-v",
      expect.any(Object),
      "durable",
    );
  });

  it("sets cache durability to transient for uncertain signals", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-dur-u");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "uncertain",
        confidence: 0.5,
        recommendation: "needs_human_review",
        evidence: "Unclear",
      }),
    );

    await verifySignal({ claim: "Some uncertain claim" });

    expect(mockSignalCacheSet).toHaveBeenCalledWith(
      "fp-dur-u",
      expect.any(Object),
      "transient",
    );
  });

  it("always returns empty flaggedClaims array", async () => {
    mockFingerprintClaim.mockResolvedValueOnce("fp-fc");
    mockSignalCacheGet.mockResolvedValueOnce(null);
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        signal: "contradicted",
        confidence: 0.1,
        recommendation: "do_not_act",
        evidence: "Wrong",
      }),
    );

    const result = await verifySignal({ claim: "Bad claim" });

    expect(result.flaggedClaims).toEqual([]);
    expect(result.flaggedClaims).toHaveLength(0);
  });
});
