import { beforeEach, describe, expect, it } from "vitest";
import {
  parsePlaywrightProxyConfig,
  resetProxyEscalationCache,
  runWithProxyFallback,
} from "../src/adapters/base-adapter.js";
import { ScraperAdapterError } from "../src/types/domain.js";

describe("residential proxy parsing and on-demand fallback", () => {
  beforeEach(() => {
    resetProxyEscalationCache();
  });

  it("parses HTTP proxy URL with credentials into Playwright proxy object", () => {
    expect(parsePlaywrightProxyConfig("")).toBeUndefined();
    expect(parsePlaywrightProxyConfig("not-a-valid-url")).toBeUndefined();
    expect(parsePlaywrightProxyConfig("http://user1:secret@proxy.example.com:3128")).toEqual({
      server: "http://proxy.example.com:3128",
      username: "user1",
      password: "secret",
    });
  });

  it("tries direct first in fallback mode, escalates on ANTI_BOT_GATE, and caches proxy preference", async () => {
    const calls: boolean[] = [];

    const firstResult = await runWithProxyFallback(
      "LATAM_PASS",
      async (useProxy) => {
        calls.push(useProxy);
        if (!useProxy) {
          throw new ScraperAdapterError("ANTI_BOT_GATE", "LATAM_PASS", "guard", "Access Denied");
        }
        return "ok-via-proxy";
      },
      { mode: "fallback", hasProxy: true, nowMs: 1_000_000, ttlMs: 60_000 },
    );

    expect(firstResult).toBe("ok-via-proxy");
    expect(calls).toEqual([false, true]);

    // Subsequent calls inside TTL skip blocked direct attempt
    const secondCalls: boolean[] = [];
    const secondResult = await runWithProxyFallback(
      "LATAM_PASS",
      async (useProxy) => {
        secondCalls.push(useProxy);
        return "cached-proxy";
      },
      { mode: "fallback", hasProxy: true, nowMs: 1_010_000, ttlMs: 60_000 },
    );

    expect(secondResult).toBe("cached-proxy");
    expect(secondCalls).toEqual([true]);
  });

  it("does not fall back when mode is off", async () => {
    await expect(
      runWithProxyFallback(
        "SMILES",
        async () => {
          throw new ScraperAdapterError("ANTI_BOT_GATE", "SMILES", "guard", "blocked");
        },
        { mode: "off", hasProxy: true },
      ),
    ).rejects.toThrow("blocked");
  });

  it("does not poison proxy cache when fallback proxy attempt itself fails", async () => {
    await expect(
      runWithProxyFallback(
        "TUDOAZUL",
        async (useProxy) => {
          throw new ScraperAdapterError(
            useProxy ? "TRANSIENT_TIMEOUT" : "ANTI_BOT_GATE",
            "TUDOAZUL",
            "guard",
            useProxy ? "ERR_PROXY_CONNECTION_FAILED" : "Access Denied",
          );
        },
        { mode: "fallback", hasProxy: true, nowMs: 2_000_000, ttlMs: 60_000 },
      ),
    ).rejects.toThrow("ERR_PROXY_CONNECTION_FAILED");

    const nextCalls: boolean[] = [];
    const res = await runWithProxyFallback(
      "TUDOAZUL",
      async (useProxy) => {
        nextCalls.push(useProxy);
        return "direct-ok";
      },
      { mode: "fallback", hasProxy: true, nowMs: 2_010_000, ttlMs: 60_000 },
    );
    expect(res).toBe("direct-ok");
    expect(nextCalls).toEqual([false]);
  });
});
