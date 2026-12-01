import { describe, expect, it } from "vitest";
import {
  authorizeAdminRequest,
  extractClientIp,
  hasValidAdminToken,
  isDirectLocalRequest,
  SlidingWindowRateLimiter,
} from "../src/api/security.js";
import { buildServer } from "../src/api/server.js";

describe("API security & rate limiting", () => {
  it("distinguishes direct local loopback from proxied external requests", () => {
    expect(isDirectLocalRequest({}, "127.0.0.1")).toBe(true);
    expect(isDirectLocalRequest({}, "::1")).toBe(true);
    expect(isDirectLocalRequest({ "x-forwarded-for": "1.2.3.4" }, "127.0.0.1")).toBe(false);
    expect(isDirectLocalRequest({ "cf-connecting-ip": "1.2.3.4" }, "127.0.0.1")).toBe(false);
    expect(isDirectLocalRequest({}, "203.0.113.10")).toBe(false);

    expect(
      extractClientIp({ "cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "10.0.0.1" }, "127.0.0.1"),
    ).toBe("198.51.100.7");
  });

  it("validates admin tokens via x-api-key or Bearer header", () => {
    const token = "super-secret-radar-token";
    expect(hasValidAdminToken({ "x-api-key": token }, token)).toBe(true);
    expect(hasValidAdminToken({ authorization: `Bearer ${token}` }, token)).toBe(true);
    expect(hasValidAdminToken({ "x-api-key": "wrong" }, token)).toBe(false);
    expect(hasValidAdminToken({}, "")).toBe(false);

    expect(
      authorizeAdminRequest({ "x-forwarded-for": "8.8.8.8", "x-api-key": token }, "127.0.0.1", token),
    ).toBe(true);
    expect(authorizeAdminRequest({ "x-forwarded-for": "8.8.8.8" }, "127.0.0.1", token)).toBe(false);
  });

  it("enforces sliding window rate limits cleanly", () => {
    const limiter = new SlidingWindowRateLimiter(100);
    const now = 1_700_000_000_000;
    expect(limiter.check("api:1.2.3.4", 2, 60_000, now).allowed).toBe(true);
    expect(limiter.check("api:1.2.3.4", 2, 60_000, now + 100).allowed).toBe(true);

    const blocked = limiter.check("api:1.2.3.4", 2, 60_000, now + 200);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(59);
  });

  it("blocks external unauthenticated access to mutations, diagnostics and live probes", async () => {
    const app = buildServer();
    try {
      const headers = { "x-forwarded-for": "203.0.113.55" };

      const resScan = await app.inject({ method: "POST", url: "/scans/run", headers, payload: {} });
      expect(resScan.statusCode).toBe(401);

      const resCollect = await app.inject({
        method: "POST",
        url: "/oferta-voos/collect",
        headers,
        payload: {},
      });
      expect(resCollect.statusCode).toBe(401);

      const resPlaybooks = await app.inject({ method: "GET", url: "/playbooks", headers });
      expect(resPlaybooks.statusCode).toBe(401);

      const resDrifts = await app.inject({ method: "GET", url: "/drift-events", headers });
      expect(resDrifts.statusCode).toBe(401);

      const resLive = await app.inject({
        method: "GET",
        url: "/verify/routine?live=true",
        headers,
      });
      expect(resLive.statusCode).toBe(401);

      const resArchiveMut = await app.inject({
        method: "POST",
        url: "/archive/expired",
        headers,
        payload: {},
      });
      expect(resArchiveMut.statusCode).toBe(401);

      const resPublicRoot = await app.inject({ method: "GET", url: "/", headers });
      expect(resPublicRoot.statusCode).toBe(200);
      expect(resPublicRoot.headers["x-content-type-options"]).toBe("nosniff");
      expect(resPublicRoot.headers["x-frame-options"]).toBe("DENY");
    } finally {
      await app.close();
    }
  });
});
