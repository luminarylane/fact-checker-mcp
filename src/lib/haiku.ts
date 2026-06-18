/**
 * Anthropic Haiku SDK wrapper.
 * Lazy singleton client with local rate limiting and retry logic.
 */

import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import type { HaikuUsage } from "../types.js";
import { withRetry } from "./rate-limiter.js";

let client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!client) {
    client = new Anthropic({ apiKey: config.anthropicApiKey });
  }
  return client;
}

interface CallHaikuOptions {
  model?: string;
  maxTokens?: number;
}

/** Result from callHaiku — parsed JSON data plus token usage for cost attribution. */
export interface CallHaikuResult<T> {
  data: T;
  usage: HaikuUsage;
  model: string;
}

/**
 * Call Haiku with a system + user prompt and parse the response as JSON.
 * Uses the token-bucket rate limiter and retries up to 3x on 429.
 *
 * Returns both the parsed data and token usage for cost attribution.
 */
export async function callHaiku<T>(
  system: string,
  user: string,
  opts?: CallHaikuOptions,
): Promise<CallHaikuResult<T>> {
  const model = opts?.model ?? config.anthropicModel;
  const maxTokens = opts?.maxTokens ?? 1024;

  const response = await withRetry(() =>
    getClient().messages.create({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
    }),
  );

  const textBlock = response.content.find(
    (b): b is Anthropic.TextBlock => b.type === "text",
  );
  if (!textBlock) {
    throw new Error("No text content in Haiku response");
  }

  // Extract token usage from the API response
  const usage: HaikuUsage = {
    inputTokens: response.usage?.input_tokens ?? 0,
    outputTokens: response.usage?.output_tokens ?? 0,
  };

  // Strip markdown code fences that Haiku sometimes wraps around JSON
  const raw = textBlock.text
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "")
    .trim();

  try {
    return { data: JSON.parse(raw) as T, usage, model };
  } catch {
    throw new Error(
      `Haiku returned non-JSON response: ${textBlock.text.slice(0, 200)}`,
    );
  }
}
