/**
 * Fact-Checker MCP Server Configuration
 */

import type { Durability } from "./types.js";

export const config = {
  port: parseInt(process.env.PORT || "8004", 10),
  mcpPort: parseInt(process.env.MCP_PORT || "8005", 10),
  host: process.env.HOST || "0.0.0.0",

  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001",

  redisUrl: process.env.REDIS_URL || "redis://localhost:6379",

  cacheTtl: {
    permanent: -1,
    durable: 90 * 24 * 3600,
    transient: 48 * 3600,
    volatile: 3 * 3600,
  } as Record<Durability, number>,

  serverName: "fact-checker-mcp",
  serverVersion: "0.1.0",
};

// Fail fast if API key is missing — verifySignal/verifyContent need it
if (!config.anthropicApiKey) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("ANTHROPIC_API_KEY is required in production");
  }
  console.warn(
    "⚠ ANTHROPIC_API_KEY not set — verifySignal/verifyContent will fail. " +
      "Copy .env.example to .env and add your key.",
  );
}
