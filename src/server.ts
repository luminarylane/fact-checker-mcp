/**
 * REST API server for the Fact-Checker service.
 * Provides /health endpoint. Tool-specific routes added by later tickets.
 */

import express, { Request, Response } from "express";
import logger from "./lib/logger.js";
import { config } from "./config.js";
import { extractClaims } from "./services/extract.js";
import { verifyContent } from "./services/verify-content.js";
import { verifySignal } from "./services/verify-signal.js";
import { searchFacts } from "./lib/cache.js";
import { CLAIM_TYPES, DURABILITIES, ValidationError } from "./types.js";
import type { Durability } from "./types.js";

export const app = express();
app.use(express.json());

// Request logging + Prometheus metrics
import {
  httpRequestsTotal,
  httpRequestDuration,
  registry,
} from "./lib/metrics.js";

app.use((req, res, next) => {
  if (req.path === "/metrics" || req.path === "/health") return next();
  const start = Date.now();
  logger.info(`[REST] ${req.method} ${req.path}`);
  res.on("finish", () => {
    const durationSec = (Date.now() - start) / 1000;
    httpRequestsTotal
      .labels(req.method, req.path, String(res.statusCode))
      .inc();
    httpRequestDuration.labels(req.method, req.path).observe(durationSec);
  });
  next();
});

// Prometheus metrics endpoint
app.get("/metrics", async (_req: Request, res: Response) => {
  res.set("Content-Type", registry.contentType);
  res.send(await registry.metrics());
});

app.get("/health", (_req, res) => {
  res.json({
    status: "healthy",
    server: config.serverName,
    version: config.serverVersion,
  });
});

app.post("/api/extract-claims", async (req: Request, res: Response) => {
  const { text, claimTypes } = req.body;

  if (!text || typeof text !== "string" || !text.trim()) {
    res.status(400).json({ error: "Missing or invalid 'text' field" });
    return;
  }

  if (claimTypes !== undefined && !Array.isArray(claimTypes)) {
    res.status(400).json({ error: "'claimTypes' must be an array" });
    return;
  }

  const validTypes = new Set<string>(CLAIM_TYPES);
  const invalidTypes = claimTypes?.filter(
    (t: unknown) => typeof t !== "string" || !validTypes.has(t),
  );
  if (invalidTypes?.length) {
    res.status(400).json({
      error: `Invalid claim types: ${invalidTypes.join(", ")}. Valid: ${CLAIM_TYPES.join(", ")}`,
    });
    return;
  }

  try {
    const result = await extractClaims({ text, claimTypes });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`[REST] extractClaims failed: ${message}`);
    res.status(500).json({ error: "Extract claims failed", message });
  }
});

app.post("/api/verify-content", async (req: Request, res: Response) => {
  const { content, brandData, webContext, maxClaims } = req.body;

  if (!content || typeof content !== "string" || !content.trim()) {
    res.status(400).json({ error: "Missing or invalid 'content' field" });
    return;
  }

  if (
    brandData !== undefined &&
    (typeof brandData !== "object" ||
      brandData === null ||
      Array.isArray(brandData))
  ) {
    res.status(400).json({ error: "'brandData' must be an object" });
    return;
  }

  if (webContext !== undefined && !Array.isArray(webContext)) {
    res.status(400).json({ error: "'webContext' must be an array" });
    return;
  }

  if (
    maxClaims !== undefined &&
    (typeof maxClaims !== "number" ||
      !Number.isInteger(maxClaims) ||
      maxClaims < 1)
  ) {
    res.status(400).json({ error: "'maxClaims' must be a positive integer" });
    return;
  }

  try {
    const result = await verifyContent({
      content,
      brandData,
      webContext,
      maxClaims,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`[REST] verifyContent failed: ${message}`);

    if (err instanceof ValidationError) {
      res.status(400).json({ error: "Verify content failed", message });
    } else {
      res.status(500).json({ error: "Verify content failed", message });
    }
  }
});

app.post("/api/verify-signal", async (req: Request, res: Response) => {
  const { claim, source, brandId, webContext } = req.body;

  if (!claim || typeof claim !== "string" || !claim.trim()) {
    res.status(400).json({ error: "Missing or invalid 'claim' field" });
    return;
  }

  if (source !== undefined && typeof source !== "string") {
    res.status(400).json({ error: "'source' must be a string" });
    return;
  }

  if (brandId !== undefined && typeof brandId !== "string") {
    res.status(400).json({ error: "'brandId' must be a string" });
    return;
  }

  if (webContext !== undefined && !Array.isArray(webContext)) {
    res.status(400).json({ error: "'webContext' must be an array" });
    return;
  }

  try {
    const result = await verifySignal({ claim, source, brandId, webContext });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`[REST] verifySignal failed: ${message}`);

    if (err instanceof ValidationError) {
      res.status(400).json({ error: "Verify signal failed", message });
    } else {
      res.status(500).json({ error: "Verify signal failed", message });
    }
  }
});

app.get("/api/fact-memory", async (req: Request, res: Response) => {
  const queryParam = req.query.query;

  if (!queryParam || typeof queryParam !== "string" || !queryParam.trim()) {
    res.status(400).json({ error: "Missing or invalid 'query' parameter" });
    return;
  }

  const limitRaw = req.query.limit;
  let limit: number | undefined;
  if (limitRaw !== undefined) {
    limit = parseInt(limitRaw as string, 10);
    if (isNaN(limit) || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      res
        .status(400)
        .json({ error: "'limit' must be an integer between 1 and 50" });
      return;
    }
  }

  const durabilityRaw = req.query.durability as string | undefined;
  let durability: Durability | undefined;
  if (durabilityRaw !== undefined) {
    if (!(DURABILITIES as readonly string[]).includes(durabilityRaw)) {
      res.status(400).json({
        error: `Invalid durability. Valid: ${DURABILITIES.join(", ")}`,
      });
      return;
    }
    durability = durabilityRaw as Durability;
  }

  const minConfRaw = req.query.minConfidence;
  let minConfidence: number | undefined;
  if (minConfRaw !== undefined) {
    minConfidence = parseFloat(minConfRaw as string);
    if (isNaN(minConfidence) || minConfidence < 0 || minConfidence > 1) {
      res
        .status(400)
        .json({ error: "'minConfidence' must be a number between 0 and 1" });
      return;
    }
  }

  try {
    const result = await searchFacts({
      query: queryParam,
      limit,
      durability,
      minConfidence,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err }, "[REST] searchFacts failed");

    if (err instanceof ValidationError) {
      res.status(400).json({ error: "Fact memory search failed", message });
    } else {
      res.status(500).json({ error: "Fact memory search failed", message });
    }
  }
});
