import { describe, it, expect, afterAll } from "vitest";
import { makeApp } from "./helpers.js";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;
afterAll(async () => { await app?.close(); });

describe("health", () => {
  it("GET /api/health returns ok", async () => {
    app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
  });
});
