import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../lib/haiku.js", () => ({
  callHaiku: vi.fn(),
}));

import { callHaiku } from "../lib/haiku.js";
import { fingerprintClaim } from "../lib/fingerprint.js";

const mockCallHaiku = vi.mocked(callHaiku);

/** Wrap a value in the CallHaikuResult shape expected by callHaiku. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function haikuResult(data: any) {
  return {
    data,
    usage: { inputTokens: 100, outputTokens: 50 },
    model: "claude-haiku-4-5-20251001",
  };
}

beforeEach(() => {
  mockCallHaiku.mockReset();
});

describe("fingerprintClaim", () => {
  it("produces a 12-char hex fingerprint", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        subject: "revenue",
        predicate: "increase",
        object: "15%",
      }),
    );

    const fp = await fingerprintClaim("Revenue grew 15% YoY");

    expect(fp).toMatch(/^[a-f0-9]{12}$/);
  });

  it("equivalent claims produce the same fingerprint", async () => {
    const triple = {
      subject: "revenue",
      predicate: "increase",
      object: "15%",
    };

    mockCallHaiku.mockResolvedValueOnce(haikuResult(triple));
    const fp1 = await fingerprintClaim("Revenue grew 15% year over year");

    mockCallHaiku.mockResolvedValueOnce(haikuResult(triple));
    const fp2 = await fingerprintClaim("Annual revenue increased by 15%");

    expect(fp1).toBe(fp2);
  });

  it("different claims produce different fingerprints", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        subject: "revenue",
        predicate: "increase",
        object: "15%",
      }),
    );
    const fp1 = await fingerprintClaim("Revenue grew 15%");

    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        subject: "apple",
        predicate: "be founded in",
        object: "1976",
      }),
    );
    const fp2 = await fingerprintClaim("Apple was founded in 1976");

    expect(fp1).not.toBe(fp2);
  });

  it("normalisation: same triple from different phrasings → same hash", async () => {
    const normalised = {
      subject: "user count",
      predicate: "be",
      object: "10000",
    };

    mockCallHaiku.mockResolvedValueOnce(haikuResult(normalised));
    const fp1 = await fingerprintClaim("We have ten thousand users");

    mockCallHaiku.mockResolvedValueOnce(haikuResult(normalised));
    const fp2 = await fingerprintClaim("User count is 10,000");

    expect(fp1).toBe(fp2);
  });

  it("throws on empty claim text", async () => {
    await expect(fingerprintClaim("")).rejects.toThrow(
      "Claim text must not be empty",
    );
    await expect(fingerprintClaim("   ")).rejects.toThrow(
      "Claim text must not be empty",
    );
  });

  it("throws when Haiku returns non-object", async () => {
    mockCallHaiku.mockResolvedValueOnce(haikuResult("not an object"));

    await expect(fingerprintClaim("Revenue grew 15%")).rejects.toThrow(
      "Invalid SPO triple",
    );
  });

  it("throws when an SPO field is empty", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        subject: "revenue",
        predicate: "",
        object: "15%",
      }),
    );

    await expect(fingerprintClaim("Revenue grew 15%")).rejects.toThrow(
      "Empty SPO field",
    );
  });

  it("throws when SPO fields are missing", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        subject: "revenue",
      }),
    );

    await expect(fingerprintClaim("Revenue grew 15%")).rejects.toThrow(
      "Invalid SPO triple",
    );
  });

  it("is deterministic — same claim always produces same fingerprint", async () => {
    const triple = {
      subject: "apple",
      predicate: "be founded in",
      object: "1976",
    };

    mockCallHaiku.mockResolvedValueOnce(haikuResult(triple));
    const fp1 = await fingerprintClaim("Apple founded 1976");

    mockCallHaiku.mockResolvedValueOnce(haikuResult(triple));
    const fp2 = await fingerprintClaim("Apple founded 1976");

    expect(fp1).toBe(fp2);
  });

  it("calls callHaiku with the SPO system prompt", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult({
        subject: "revenue",
        predicate: "increase",
        object: "15%",
      }),
    );

    await fingerprintClaim("Revenue grew 15%");

    expect(mockCallHaiku).toHaveBeenCalledOnce();
    const [systemPrompt, userText] = mockCallHaiku.mock.calls[0];
    expect(systemPrompt).toContain("SPO extraction engine");
    expect(userText).toBe("Revenue grew 15%");
  });
});
