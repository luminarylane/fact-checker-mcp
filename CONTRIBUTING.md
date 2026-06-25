# Contributing to Fact-Checker MCP Server

Thank you for your interest in contributing! This guide will help you get started.

## Development Setup

### Prerequisites

- Node.js 20+
- Redis (optional — tests use ioredis-mock)
- Git

### Installation

```bash
git clone https://github.com/luminarylane/fact-checker-mcp.git
cd fact-checker-mcp
npm install
```

## Development Workflow

### 1. Create a Branch

```bash
git checkout -b feature/your-description
```

### 2. Make Changes

Follow the existing code style and conventions.

### 3. Build & Test

```bash
npm run build
npx tsc --noEmit
npm test
```

### 4. Push and Create PR

```bash
git push origin your-branch-name
gh pr create --title "Description" --body "Details..."
```

## Code Style

- TypeScript strict mode
- `console.error` for logging (stdio may be reserved for MCP protocol)
- Untrusted content must be wrapped with `wrapUntrusted()` from `src/lib/safety.ts`

## Project Structure

```
fact-checker-mcp/
├── src/
│   ├── index.ts                  # Entry point — starts REST + MCP servers
│   ├── config.ts                 # Environment-based configuration
│   ├── server.ts                 # REST API (Express)
│   ├── mcp.ts                    # MCP server (StreamableHTTP transport)
│   ├── types.ts                  # Shared types and constants
│   ├── lib/
│   │   ├── cache.ts              # Redis semantic cache (SPO fingerprint keys)
│   │   ├── fingerprint.ts        # SPO-based claim fingerprinting
│   │   ├── haiku.ts              # Anthropic Haiku SDK wrapper
│   │   ├── hash.ts               # SHA-256 hashing utilities
│   │   ├── logger.ts             # Console logger
│   │   ├── prompts.ts            # Prompt templates for extraction/verification
│   │   ├── rate-limiter.ts       # Token-bucket rate limiter
│   │   ├── response.ts           # MCP response helpers
│   │   └── safety.ts             # Untrusted content wrapping
│   ├── services/
│   │   ├── extract.ts            # Claim extraction service
│   │   ├── verify-content.ts     # Content verification (GATE)
│   │   └── verify-signal.ts      # Signal verification (SENSE)
│   └── __tests__/                # Vitest test files
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
