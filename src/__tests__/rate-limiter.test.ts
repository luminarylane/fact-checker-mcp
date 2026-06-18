import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { checkRateLimit, withRetry } from "../lib/rate-limiter.js";

describe("checkRateLimit", () => {
  it("allows requests within limit", () => {
    const result = checkRateLimit();
    expect(result.allowed).toBe(true);
  });
});

describe("withRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns result on success", async () => {
    const result = await withRetry(() => Promise.resolve("ok"));
    expect(result).toBe("ok");
  });

  it("retries on 429 and succeeds", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("429"), { status: 429 }))
      .mockResolvedValueOnce("recovered");

    const promise = withRetry(fn);
    await vi.advanceTimersByTimeAsync(2000);
    const result = await promise;

    expect(result).toBe("recovered");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("throws non-429 errors immediately", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error("Bad request"));
    await expect(withRetry(fn)).rejects.toThrow("Bad request");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("throws after max retries on persistent 429", async () => {
    const error429 = Object.assign(new Error("429"), { status: 429 });
    const fn = vi.fn().mockImplementation(() => {
      throw error429;
    });

    // Attach .catch() immediately to prevent unhandled rejection during timer advancement
    let caughtError: Error | undefined;
    const promise = withRetry(fn).catch((e: Error) => {
      caughtError = e;
    });

    // Advance through all 3 retry backoffs: 2s + 4s + 8s
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(4000);
    await vi.advanceTimersByTimeAsync(8000);
    await promise;

    expect(caughtError?.message).toBe("429");
    // 1 initial + 3 retries = 4 calls
    expect(fn).toHaveBeenCalledTimes(4);
  });
});
