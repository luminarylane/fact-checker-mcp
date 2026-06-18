/**
 * Fact-Checker MCP Server — Entry point
 *
 * Starts two Express servers:
 *   - REST API on PORT (default 8004) for HTTP clients
 *   - MCP transport on MCP_PORT (default 8005) for AI agents
 */

import logger from "./lib/logger.js";
import { config } from "./config.js";
import { app } from "./server.js";
import { mcpApp, closeAllSessions } from "./mcp.js";
const restServer = app.listen(config.port, config.host, () => {
  logger.info(`
╔═══════════════════════════════════════════════════════════════╗
║           Fact-Checker MCP Server                             ║
╠═══════════════════════════════════════════════════════════════╣
║  REST API:    http://${config.host}:${config.port}                            ║
║  MCP Server:  http://${config.host}:${config.mcpPort}                            ║
╠═══════════════════════════════════════════════════════════════╣
║  Health:      http://localhost:${config.port}/health (REST)            ║
║               http://localhost:${config.mcpPort}/health (MCP)             ║
╚═══════════════════════════════════════════════════════════════╝
  `);
});

const mcpServer = mcpApp.listen(config.mcpPort, config.host, () => {
  logger.info(`[MCP] Listening on http://${config.host}:${config.mcpPort}`);
});

// Graceful shutdown
async function shutdown() {
  logger.info("[fact-checker] Shutting down...");
  restServer.close();
  mcpServer.close();
  await closeAllSessions();
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
