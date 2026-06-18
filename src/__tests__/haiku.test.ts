import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the Anthropic SDK before importing callHaiku
vi.mock("@anthropic-ai/sdk", () => {
  const mockCreate = vi.fn();
  class MockAnthropic {
    messages = { create: mockCreate };
    static RateLimitError = class extends Error {
      status = 429;
    };
  }
  return { default: MockAnthropic, __mockCreate: mockCreate };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mockCreate: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  const mod = await import("@anthropic-ai/sdk");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockCreate = (mod as any).__mockCreate;
  mockCreate.mockReset();
});

async function getCallHaiku() {
  const { callHaiku } = await import("../lib/haiku.js");
  return callHaiku;
}

describe("callHaiku", () => {
  it("returns parsed JSON with usage on success", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "text", text: '{"verified": true}' }],
      usage: { input_tokens: 150, output_tokens: 30 },
    });

    const callHaiku = await getCallHaiku();
    const result = await callHaiku<{ verified: boolean }>("system", "user");
    expect(result.data).toEqual({ verified: true });
    expect(result.usage).toEqual({ inputTokens: 150, outputTokens: 30 });
    expect(result.model).toBe("claude-haiku-4-5-20251001");
  });

  it("passes model and maxTokens to the SDK", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "text", text: "{}" }],
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const callHaiku = await getCallHaiku();
    await callHaiku("{}", "test", {
      model: "custom-model",
      maxTokens: 2048,
    });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "custom-model",
        max_tokens: 2048,
      }),
    );
  });

  it("throws on non-429 errors", async () => {
    mockCreate.mockRejectedValueOnce(new Error("Bad request"));

    const callHaiku = await getCallHaiku();
    await expect(callHaiku("{}", "test")).rejects.toThrow("Bad request");
  });

  it("retries on 429 errors", async () => {
    vi.useFakeTimers();
    const error429 = Object.assign(new Error("Rate limited"), { status: 429 });
    mockCreate.mockRejectedValueOnce(error429).mockResolvedValueOnce({
      content: [{ type: "text", text: '{"ok": true}' }],
      usage: { input_tokens: 50, output_tokens: 20 },
    });

    const callHaiku = await getCallHaiku();
    const promise = callHaiku<{ ok: boolean }>("sys", "usr");
    await vi.advanceTimersByTimeAsync(2000);
    const result = await promise;
    expect(result.data).toEqual({ ok: true });
    expect(mockCreate).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("strips markdown json code fences before parsing", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "text", text: '```json\n{"stripped": true}\n```' }],
      usage: { input_tokens: 50, output_tokens: 20 },
    });

    const callHaiku = await getCallHaiku();
    const result = await callHaiku<{ stripped: boolean }>("sys", "usr");
    expect(result.data).toEqual({ stripped: true });
  });

  it("strips plain code fences without language tag", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "text", text: "```\n[1, 2, 3]\n```" }],
      usage: { input_tokens: 50, output_tokens: 20 },
    });

    const callHaiku = await getCallHaiku();
    const result = await callHaiku<number[]>("sys", "usr");
    expect(result.data).toEqual([1, 2, 3]);
  });

  it("parses plain JSON without fences (no regression)", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "text", text: '{"plain": true}' }],
      usage: { input_tokens: 50, output_tokens: 20 },
    });

    const callHaiku = await getCallHaiku();
    const result = await callHaiku<{ plain: boolean }>("sys", "usr");
    expect(result.data).toEqual({ plain: true });
  });

  it("throws when no text content in response", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "x", name: "y", input: {} }],
    });

    const callHaiku = await getCallHaiku();
    await expect(callHaiku("{}", "test")).rejects.toThrow(
      "No text content in Haiku response",
    );
  });
});
