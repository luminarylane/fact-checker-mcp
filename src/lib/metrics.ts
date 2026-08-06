import client from "prom-client";

client.collectDefaultMetrics({ prefix: "fact_checker_" });

export const httpRequestsTotal = new client.Counter({
  name: "fact_checker_http_requests_total",
  help: "Total HTTP requests",
  labelNames: ["method", "route", "status"] as const,
});

export const httpRequestDuration = new client.Histogram({
  name: "fact_checker_http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "route"] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

export const factChecksTotal = new client.Counter({
  name: "fact_checker_checks_total",
  help: "Total fact check operations",
  labelNames: ["type", "result"] as const,
});

export const registry = client.register;
