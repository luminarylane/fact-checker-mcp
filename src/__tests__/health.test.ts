import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { app } from "../server.js";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(() => {
  server.close();
});

describe("REST /health", () => {
  it("returns status=healthy and serverName", async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("healthy");
    expect(body.server).toBe("fact-checker-mcp");
    expect(body.version).toBeDefined();
  });
});
