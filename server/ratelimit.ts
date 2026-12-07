import type { NextFunction, Request, Response } from 'express';

/**
 * Per-key, fixed-window rate limiter for in-process Express deployments.
 *
 * Each (key, route) pair tracks `count` requests within a `windowMs` window.
 * When the count exceeds `max`, the middleware returns 429 with a
 * `Retry-After` header indicating seconds until the current window resets.
 *
 * Scope: this is intentionally a single-process, in-memory limiter. It is
 * appropriate for the default Briefline deployment (a single Node process
 * backed by a JSON file store). For multi-replica deployments, replace with
 * a shared store (e.g. Redis-backed `express-rate-limit`).
 */

export interface RateLimitConfig {
  // Time window in milliseconds. Counts reset at the end of each window.
  windowMs: number;
  // Maximum allowed requests per window per key.
  max: number;
  // Optional human-readable label used in the 429 message body.
  label?: string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Lazy GC: every 5 minutes drop buckets that have already expired.
// Caps memory growth when many distinct IPs hit the limiter.
const GC_INTERVAL_MS = 5 * 60 * 1000;
let gcTimer: NodeJS.Timeout | null = null;
function ensureGcTimer(): void {
  if (gcTimer) return;
  gcTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, GC_INTERVAL_MS);
  // Don't keep the process alive just for GC.
  gcTimer.unref?.();
}

export function rateLimit(config: RateLimitConfig) {
  const { windowMs, max, label = 'endpoint' } = config;
  ensureGcTimer();

  return function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    // `req.ip` honours Express's `trust proxy` setting. Behind a reverse
    // proxy the deployer should set `app.set('trust proxy', 1)` so that
    // X-Forwarded-For is used; otherwise the limiter keys on the proxy IP.
    const key = `${req.ip}|${req.path}`;
    const now = Date.now();
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res
        .status(429)
        .json({ error: `Too many requests. Try again in ${retryAfterSeconds}s.` });
      return;
    }

    next();
  };
}

/**
 * Test/debug helper — clears the in-memory bucket store. Exposed so unit
 * tests (and the dev-only rate-limit probe) can reset state deterministically.
 */
export function __resetRateLimiterForTesting(): void {
  buckets.clear();
}
