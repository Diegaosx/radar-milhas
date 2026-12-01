import crypto from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function firstHeaderValue(value: string | string[] | undefined): string {
  if (!value) return "";
  return (Array.isArray(value) ? value[0] : value).split(",")[0]?.trim() ?? "";
}

/**
 * Resolves the real client IP, trusting proxy headers only when the TCP peer is loopback (Caddy).
 */
export function extractClientIp(
  headers: IncomingHttpHeaders,
  remoteAddress: string | undefined,
): string {
  const peer = (remoteAddress ?? "").trim();
  if (LOOPBACK_IPS.has(peer)) {
    const cfIp = firstHeaderValue(headers["cf-connecting-ip"]);
    if (cfIp) return cfIp;
    const xff = firstHeaderValue(headers["x-forwarded-for"]);
    if (xff) return xff;
    const realIp = firstHeaderValue(headers["x-real-ip"]);
    if (realIp) return realIp;
  }
  return peer || "unknown";
}

/**
 * Returns true only for direct local loopback calls that did NOT come through an HTTP reverse proxy.
 */
export function isDirectLocalRequest(
  headers: IncomingHttpHeaders,
  remoteAddress: string | undefined,
): boolean {
  const peer = (remoteAddress ?? "").trim();
  if (!LOOPBACK_IPS.has(peer)) return false;

  return !(
    headers["x-forwarded-for"] ||
    headers["cf-connecting-ip"] ||
    headers["x-real-ip"] ||
    headers["forwarded"]
  );
}

/**
 * Constant-time token validation against x-api-key or Authorization: Bearer <token>.
 */
export function hasValidAdminToken(
  headers: IncomingHttpHeaders,
  expectedToken: string,
): boolean {
  if (!expectedToken) return false;

  const keyHeader = firstHeaderValue(headers["x-api-key"]);
  const authHeader = firstHeaderValue(headers["authorization"]);
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";

  const candidate = keyHeader || bearerToken;
  if (!candidate) return false;

  const expectedBuf = Buffer.from(expectedToken, "utf8");
  const candidateBuf = Buffer.from(candidate, "utf8");
  if (expectedBuf.length !== candidateBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

export function authorizeAdminRequest(
  headers: IncomingHttpHeaders,
  remoteAddress: string | undefined,
  expectedToken: string,
): boolean {
  return (
    isDirectLocalRequest(headers, remoteAddress) ||
    hasValidAdminToken(headers, expectedToken)
  );
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * Bounded in-memory fixed-window rate limiter to protect API and PostgreSQL under public traffic.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly maxBuckets: number;

  constructor(maxBuckets = 10_000) {
    this.maxBuckets = maxBuckets;
  }

  check(
    key: string,
    limit: number,
    windowMs: number,
    nowMs = Date.now(),
  ): { allowed: boolean; remaining: number; retryAfterSec: number } {
    if (this.buckets.size >= this.maxBuckets) {
      for (const [k, entry] of this.buckets) {
        if (entry.resetAt <= nowMs) this.buckets.delete(k);
      }
      if (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey) this.buckets.delete(oldestKey);
      }
    }

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= nowMs) {
      this.buckets.set(key, { count: 1, resetAt: nowMs + windowMs });
      return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSec: 0 };
    }

    if (existing.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, limit - existing.count),
      retryAfterSec: 0,
    };
  }
}
