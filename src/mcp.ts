/**
 * MCP server for the Fact-Checker service.
 *
 * Streamable HTTP transport over Express — same pattern as mcp-server.
 * Simplified session tracking (no auth) for agent-to-agent communication.
 * Tool registration happens in later tickets (#769-#774).
 */

import express, { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import logger from "./lib/logger.js";
import {
  getSessionTrace,
  flushLangfuse,
  shutdownLangfuse,
} from "./lib/langfuse.js";
import { config } from "./config.js";
import { extractClaims } from "./services/extract.js";
import { verifyContent } from "./services/verify-content.js";
import { verifySignal } from "./services/verify-signal.js";
import { searchFacts } from "./lib/cache.js";
import { textResult, errorResult, senseResult } from "./lib/response.js";
import { CLAIM_TYPES, DURABILITIES, ValidationError } from "./types.js";

// Active sessions (no auth — internal agent-to-agent use)
const sessions = new Map<
  string,
  {
    transport: StreamableHTTPServerTransport;
    server: McpServer;
    createdAt: Date;
  }
>();

const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CONCURRENT_SESSIONS = 30;

/**
 * Create a new MCP server instance with no tools registered yet.
 * Tools will be added incrementally by tickets #769-#774.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: config.serverName,
    version: config.serverVersion,
  });

  server.registerTool(
    "extractClaims",
    {
      description:
        "Extract verifiable claims from text with type and durability classification",
      inputSchema: {
        text: z.string().describe("The text to extract claims from"),
        claimTypes: z
          .array(z.enum(CLAIM_TYPES))
          .optional()
          .describe(
            "Optional filter: only return claims of these types (statistic, company_fact, quote, product_claim, market_assertion, opinion)",
          ),
      },
    },
    async (args) => {
      const trace = getSessionTrace("fact-checker-mcp");
      const span = trace?.span({ name: "tool:extractClaims", input: args });
      try {
        const result = await extractClaims({
          text: args.text,
          claimTypes: args.claimTypes,
        });
        span?.update({ output: result });
        return senseResult(result, "Fact-Checker");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ err }, "[MCP] extractClaims failed");
        span?.update({ output: { error: message }, level: "ERROR" });
        return errorResult("EXTRACT_CLAIMS_FAILED", message);
      } finally {
        span?.end();
      }
    },
  );

  server.registerTool(
    "verifyContent",
    {
      description:
        "Verify outbound marketing content — extracts claims, checks each against cache + Haiku, returns verdicts and corrected content",
      inputSchema: {
        content: z.string().describe("The content to verify"),
        brandData: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Brand-specific data to use as a high-authority source"),
        webContext: z
          .array(z.record(z.string(), z.unknown()))
          .optional()
          .describe("Web search results or external context for verification"),
        maxClaims: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Maximum number of claims to verify (default 20). Increase for long-form content.",
          ),
      },
    },
    async (args) => {
      const trace = getSessionTrace("fact-checker-mcp");
      const span = trace?.span({ name: "tool:verifyContent", input: args });
      try {
        const result = await verifyContent(args);
        span?.update({ output: result });
        return textResult(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ err }, "[MCP] verifyContent failed");
        span?.update({ output: { error: message }, level: "ERROR" });

        if (err instanceof ValidationError) {
          return errorResult("VERIFY_CONTENT_FAILED", message, {
            action: `FIX_INPUT: ${message}`,
          });
        }

        return errorResult("VERIFY_CONTENT_FAILED", message, {
          action:
            "RETRY: An unexpected error occurred. Retry the request. If it persists, try with shorter content.",
        });
      } finally {
        span?.end();
      }
    },
  );

  server.registerTool(
    "verifySignal",
    {
      description:
        "Verify an inbound signal claim — checks a single claim against cache + Haiku and returns a trust assessment with action recommendation",
      inputSchema: {
        claim: z.string().describe("The inbound signal claim to verify"),
        source: z
          .string()
          .optional()
          .describe("Where the signal originated (e.g. news feed, API)"),
        brandId: z
          .string()
          .optional()
          .describe("Brand ID for context (not used as a verification source)"),
        webContext: z
          .array(z.record(z.string(), z.unknown()))
          .optional()
          .describe("Web search results or external context for verification"),
      },
    },
    async (args) => {
      const trace = getSessionTrace("fact-checker-mcp");
      const span = trace?.span({ name: "tool:verifySignal", input: args });
      try {
        const result = await verifySignal(args);
        span?.update({ output: result });
        return textResult(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ err }, "[MCP] verifySignal failed");
        span?.update({ output: { error: message }, level: "ERROR" });

        if (err instanceof ValidationError) {
          return errorResult("VERIFY_SIGNAL_FAILED", message, {
            action: `FIX_INPUT: ${message}`,
          });
        }

        return errorResult("VERIFY_SIGNAL_FAILED", message, {
          action:
            "RETRY: An unexpected error occurred. Retry the request. If it persists, try with a simpler claim.",
        });
      } finally {
        span?.end();
      }
    },
  );

  server.registerTool(
    "getFactMemory",
    {
      description:
        "Search the fact-checker cache for previously verified claims — avoids re-verification during THINK phase",
      inputSchema: {
        query: z
          .string()
          .describe("Keywords to search for in cached claim text"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum results to return (default 10, max 50)"),
        durability: z
          .enum(DURABILITIES)
          .optional()
          .describe("Filter by durability level"),
        minConfidence: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Minimum confidence threshold (0-1)"),
      },
    },
    async (args) => {
      const trace = getSessionTrace("fact-checker-mcp");
      const span = trace?.span({ name: "tool:getFactMemory", input: args });
      try {
        const result = await searchFacts(args);
        span?.update({ output: result });
        return textResult(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ err }, "[MCP] getFactMemory failed");
        span?.update({ output: { error: message }, level: "ERROR" });

        if (err instanceof ValidationError) {
          return errorResult("GET_FACT_MEMORY_FAILED", message, {
            action: `FIX_INPUT: ${message}`,
          });
        }

        return errorResult("GET_FACT_MEMORY_FAILED", message, {
          action:
            "RETRY: An unexpected error occurred. Retry the request. If it persists, the cache may be unavailable.",
        });
      } finally {
        span?.end();
      }
    },
  );

  return server;
}

// Express app for MCP transport
export const mcpApp = express();
mcpApp.use(express.json());

// Request logging (skip health checks to reduce noise)
mcpApp.use((req: Request, _res: Response, next) => {
  if (req.path !== "/health") {
    const sessionId = req.headers["mcp-session-id"] || "none";
    const method = req.body?.method || "-";
    logger.info(
      `[MCP] ${req.method} ${req.path} session=${sessionId} rpc=${method}`,
    );
  }
  next();
});

// --- MCP endpoint: POST for tool calls ---
mcpApp.post("/mcp", async (req: Request, res: Response) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  let transport: StreamableHTTPServerTransport;

  if (sessionId && sessions.has(sessionId)) {
    transport = sessions.get(sessionId)!.transport;
  } else if (!sessionId && isInitializeRequest(req.body)) {
    // Enforce concurrent session limit
    if (sessions.size >= MAX_CONCURRENT_SESSIONS) {
      logger.warn(
        `[MCP] Session limit reached (${sessions.size}/${MAX_CONCURRENT_SESSIONS})`,
      );
      res.status(429).json({
        error: "Too many concurrent sessions",
        message: `Maximum ${MAX_CONCURRENT_SESSIONS} sessions allowed`,
        action:
          "RETRY_AFTER_WAIT: Wait 30s then retry. An existing session may expire.",
      });
      return;
    }

    let mcpServer: McpServer;
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, {
          transport,
          server: mcpServer,
          createdAt: new Date(),
        });
        logger.info(`[MCP] Session initialized: ${id}`);
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
        logger.info(`[MCP] Session closed: ${id}`);
      },
    });

    transport.onclose = () => {
      if (transport.sessionId) {
        sessions.delete(transport.sessionId);
      }
    };

    try {
      mcpServer = createMcpServer();
      await mcpServer.connect(transport);
    } catch (err) {
      logger.error({ err }, "[MCP] Failed to create server");
      res.status(500).json({ error: "Failed to initialize MCP session" });
      return;
    }
  } else {
    logger.warn(`[MCP] Invalid session request — id=${sessionId || "none"}`);
    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Invalid session" },
      id: null,
    });
    return;
  }

  try {
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    logger.error({ err }, "[MCP] Request handling failed");
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal server error" });
    }
  }
});

// --- MCP endpoint: GET (SSE streams) and DELETE (session cleanup) ---
async function handleSessionRequest(
  method: string,
  req: Request,
  res: Response,
): Promise<void> {
  const sessionId = req.headers["mcp-session-id"] as string;
  const session = sessions.get(sessionId);

  if (session) {
    try {
      await session.transport.handleRequest(req, res);
    } catch (err) {
      logger.error({ err }, `[MCP] ${method} request handling failed`);
      if (!res.headersSent) {
        res.status(500).json({ error: "Internal server error" });
      }
    }
  } else {
    logger.warn(`[MCP] ${method} — session not found: ${sessionId}`);
    res.status(400).json({ error: "Invalid session" });
  }
}

mcpApp.get("/mcp", (req, res) => handleSessionRequest("GET", req, res));
mcpApp.delete("/mcp", (req, res) => handleSessionRequest("DELETE", req, res));

// --- Health check ---
mcpApp.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "healthy",
    server: config.serverName,
    version: config.serverVersion,
    activeSessions: sessions.size,
  });
});

// --- Session cleanup (every 5 minutes) ---
async function cleanupSessions(): Promise<void> {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (now - session.createdAt.getTime() > SESSION_TIMEOUT_MS) {
      logger.info(`[MCP] Cleaning up expired session: ${id}`);
      try {
        await session.server.close();
        session.transport.close?.();
      } catch (err) {
        logger.error({ err }, `[MCP] Error closing session ${id}`);
      }
      sessions.delete(id);
    }
  }
}

let cleanupInterval: NodeJS.Timeout | null = setInterval(
  cleanupSessions,
  5 * 60 * 1000,
);

/** Cleanup all sessions and stop the cleanup interval (called during shutdown) */
export async function closeAllSessions(): Promise<void> {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
  for (const [id, session] of sessions.entries()) {
    try {
      await session.server.close();
      session.transport.close?.();
    } catch (err) {
      logger.error({ err }, `[MCP] Error closing session ${id}`);
    }
    sessions.delete(id);
  }
}
