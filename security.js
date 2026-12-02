import crypto from "node:crypto";
const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
function firstHeaderValue(value) {
    if (!value)
        return "";
    return (Array.isArray(value) ? value[0] : value).split(",")[0]?.trim() ?? "";
}
/**
 * Resolves the real client IP, trusting proxy headers only when the TCP peer is loopback (Caddy).
 */
export function extractClientIp(headers, remoteAddress) {
    const peer = (remoteAddress ?? "").trim();
    if (LOOPBACK_IPS.has(peer)) {
        const cfIp = firstHeaderValue(headers["cf-connecting-ip"]);
        if (cfIp)
            return cfIp;
        const xff = firstHeaderValue(headers["x-forwarded-for"]);
        if (xff)
            return xff;
        const realIp = firstHeaderValue(headers["x-real-ip"]);
        if (realIp)
            return realIp;
    }
    return peer || "unknown";
}
/**
 * Returns true only for direct local loopback calls that did NOT come through an HTTP reverse proxy.
 */
export function isDirectLocalRequest(headers, remoteAddress) {
    const peer = (remoteAddress ?? "").trim();
    if (!LOOPBACK_IPS.has(peer))
        return false;
    return !(headers["x-forwarded-for"] ||
        headers["cf-connecting-ip"] ||
        headers["x-real-ip"] ||
        headers["forwarded"]);
}
/**
 * Constant-time token validation against x-api-key or Authorization: Bearer <token>.
 */
export function hasValidAdminToken(headers, expectedToken) {
    if (!expectedToken)
        return false;
    const keyHeader = firstHeaderValue(headers["x-api-key"]);
    const authHeader = firstHeaderValue(headers["authorization"]);
    const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
    const candidate = keyHeader || bearerToken;
    if (!candidate)
        return false;
    const expectedBuf = Buffer.from(expectedToken, "utf8");
    const candidateBuf = Buffer.from(candidate, "utf8");
    if (expectedBuf.length !== candidateBuf.length)
        return false;
    return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}
export function authorizeAdminRequest(headers, remoteAddress, expectedToken) {
    return (isDirectLocalRequest(headers, remoteAddress) ||
        hasValidAdminToken(headers, expectedToken));
}
/**
 * Bounded in-memory fixed-window rate limiter to protect API and PostgreSQL under public traffic.
 */
export class SlidingWindowRateLimiter {
    buckets = new Map();
    maxBuckets;
    constructor(maxBuckets = 10_000) {
        this.maxBuckets = maxBuckets;
    }
    check(key, limit, windowMs, nowMs = Date.now()) {
        if (this.buckets.size >= this.maxBuckets) {
            for (const [k, entry] of this.buckets) {
                if (entry.resetAt <= nowMs)
                    this.buckets.delete(k);
            }
            if (this.buckets.size >= this.maxBuckets) {
                const oldestKey = this.buckets.keys().next().value;
                if (oldestKey)
                    this.buckets.delete(oldestKey);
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
//# sourceMappingURL=security.js.map