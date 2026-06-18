import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock callHaiku at the service boundary
vi.mock("../lib/haiku.js", () => ({
  callHaiku: vi.fn(),
}));

import { callHaiku } from "../lib/haiku.js";
import { extractClaims } from "../services/extract.js";

const mockCallHaiku = vi.mocked(callHaiku);

/** Wrap a value in the CallHaikuResult shape. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function haikuResult(data: any) {
  return {
    data,
    usage: { inputTokens: 200, outputTokens: 100 },
    model: "claude-haiku-4-5-20251001",
  };
}

beforeEach(() => {
  mockCallHaiku.mockReset();
});

describe("extractClaims", () => {
  it("extracts statistics and product claims from marketing copy", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult([
        {
          text: "Our platform serves 10,000 users",
          type: "statistic",
          durability: "transient",
          context: "Our platform serves 10,000 users across 50 countries.",
          position: 0,
        },
        {
          text: "Founded in 2020",
          type: "company_fact",
          durability: "permanent",
          context: "Founded in 2020, we have grown rapidly.",
          position: 45,
        },
      ]),
    );

    const result = await extractClaims({
      text: "Our platform serves 10,000 users across 50 countries. Founded in 2020, we have grown rapidly.",
    });

    expect(result.claims).toHaveLength(2);
    expect(result.claims[0].type).toBe("statistic");
    expect(result.claims[1].type).toBe("company_fact");
    expect(result.summary.total).toBe(2);
    expect(result.summary.byType).toEqual({ statistic: 1, company_fact: 1 });
  });

  it("assigns deterministic IDs based on claim text", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult([
        {
          text: "Revenue grew 40% year-over-year",
          type: "statistic",
          durability: "volatile",
          context: "Revenue grew 40% year-over-year in Q3.",
          position: 0,
        },
      ]),
    );

    const result = await extractClaims({
      text: "Revenue grew 40% year-over-year in Q3.",
    });

    expect(result.claims[0].id).toMatch(/^[a-f0-9]{12}$/);

    // Same text should produce same ID
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult([
        {
          text: "Revenue grew 40% year-over-year",
          type: "statistic",
          durability: "volatile",
          context: "Revenue grew 40% year-over-year in Q3.",
          position: 0,
        },
      ]),
    );

    const result2 = await extractClaims({
      text: "Revenue grew 40% year-over-year in Q3.",
    });
    expect(result2.claims[0].id).toBe(result.claims[0].id);
  });

  it("extracts quotes, company facts, and market assertions from news", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult([
        {
          text: "Acme Corp reported $2B in revenue",
          type: "company_fact",
          durability: "transient",
          context: "Acme Corp reported $2B in revenue for fiscal year 2025.",
          position: 0,
        },
        {
          text: 'CEO Jane Doe said "We expect continued growth"',
          type: "quote",
          durability: "permanent",
          context:
            'CEO Jane Doe said "We expect continued growth" during the earnings call.',
          position: 55,
        },
        {
          text: "The market for cloud services is projected at $500B",
          type: "market_assertion",
          durability: "durable",
          context:
            "The market for cloud services is projected at $500B by analysts.",
          position: 130,
        },
      ]),
    );

    const result = await extractClaims({
      text: 'Acme Corp reported $2B in revenue. CEO Jane Doe said "We expect continued growth". The cloud market is $500B.',
    });

    expect(result.claims).toHaveLength(3);
    expect(result.summary.byType).toEqual({
      company_fact: 1,
      quote: 1,
      market_assertion: 1,
    });
  });

  it("returns empty claims array when no claims are found", async () => {
    mockCallHaiku.mockResolvedValueOnce(haikuResult([]));

    const result = await extractClaims({
      text: "Hello, how are you today?",
    });

    expect(result.claims).toEqual([]);
    expect(result.summary.total).toBe(0);
    expect(result.summary.byType).toEqual({});
  });

  it("filters claims by claimTypes when provided", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult([
        {
          text: "10,000 active users",
          type: "statistic",
          durability: "transient",
          context: "We have 10,000 active users.",
          position: 0,
        },
        {
          text: "Founded in 2020",
          type: "company_fact",
          durability: "permanent",
          context: "Founded in 2020 in San Francisco.",
          position: 30,
        },
        {
          text: "Our AI generates content 5x faster",
          type: "product_claim",
          durability: "durable",
          context: "Our AI generates content 5x faster than competitors.",
          position: 65,
        },
      ]),
    );

    const result = await extractClaims({
      text: "We have 10,000 active users. Founded in 2020. Our AI generates content 5x faster.",
      claimTypes: ["statistic", "product_claim"],
    });

    expect(result.claims).toHaveLength(2);
    expect(
      result.claims.every((c) =>
        ["statistic", "product_claim"].includes(c.type),
      ),
    ).toBe(true);
    expect(result.summary.total).toBe(2);
  });

  it("classifies durability correctly (permanent vs volatile)", async () => {
    mockCallHaiku.mockResolvedValueOnce(
      haikuResult([
        {
          text: "Apple was founded in 1976",
          type: "company_fact",
          durability: "permanent",
          context: "Apple was founded in 1976 by Steve Jobs.",
          position: 0,
        },
        {
          text: "Apple stock is trading at $185",
          type: "statistic",
          durability: "volatile",
          context: "Apple stock is trading at $185 today.",
          position: 42,
        },
      ]),
    );

    const result = await extractClaims({
      text: "Apple was founded in 1976 by Steve Jobs. Apple stock is trading at $185 today.",
    });

    const permanent = result.claims.find((c) => c.durability === "permanent");
    const volatile = result.claims.find((c) => c.durability === "volatile");
    expect(permanent?.text).toContain("1976");
    expect(volatile?.text).toContain("$185");
  });

  it("throws on empty string input", async () => {
    await expect(extractClaims({ text: "" })).rejects.toThrow(
      "Text must not be empty",
    );

    await expect(extractClaims({ text: "   " })).rejects.toThrow(
      "Text must not be empty",
    );
  });

  it("passes the extraction prompt to callHaiku with wrapped text", async () => {
    mockCallHaiku.mockResolvedValueOnce(haikuResult([]));

    await extractClaims({ text: "Some text to analyze." });

    expect(mockCallHaiku).toHaveBeenCalledOnce();
    const [systemPrompt, userText] = mockCallHaiku.mock.calls[0];
    expect(systemPrompt).toContain("claim extraction engine");
    expect(userText).toContain("EXTCONTENT_");
    expect(userText).toContain("Some text to analyze.");
  });

  it("throws when callHaiku rejects", async () => {
    mockCallHaiku.mockRejectedValueOnce(
      new Error("Haiku returned non-JSON response: ..."),
    );

    await expect(extractClaims({ text: "some text" })).rejects.toThrow(
      "Haiku returned non-JSON response",
    );
  });

  it("throws when Haiku returns non-array", async () => {
    mockCallHaiku.mockResolvedValueOnce(haikuResult({ claims: [] }));

    await expect(extractClaims({ text: "some text" })).rejects.toThrow(
      "Expected array from Haiku",
    );
  });
});
