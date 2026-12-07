import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import type { Request, Response, NextFunction } from 'express';

// ---------------------------------------------------------------------------
// Rate limiting for serverless deployments.
//
// Production / Vercel: backed by Upstash Redis via @upstash/ratelimit. The
// algorithm is a sliding window with a per-key (IP + route) bucket.
//
// Tests / local dev without Redis env vars: a no-op limiter that always
// allows the request.
//
// The limiter factory can also be swapped out wholesale for tests via
// setRateLimiterBackend() — used by tests/auth.test.ts to verify the
// 429 path against a deterministic in-memory backend.
// ---------------------------------------------------------------------------

export interface RateLimitConfig {
  windowMs: number;
  max: number;
  label: string;
}

export type RateLimitResult =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number };

export interface Limiter {
  check(key: string): Promise<RateLimitResult>;
}

// One limiter per route label.
const limiters = new Map<string, Limiter>();

/** Test-only: wipe all cached limiters. */
export function __resetRateLimiterForTesting(): void {
  limiters.clear();
}

/**
 * Test-only: install a custom limiter backend. Subsequent `rateLimit()`
 * middleware will use it instead of Upstash. Pass `null` to restore the
 * default behavior (Upstash if env vars set, no-op otherwise).
 */
export function setRateLimiterBackend(factory: ((cfg: RateLimitConfig) => Limiter) | null): void {
  _backendFactory = factory;
  limiters.clear();
}

let _backendFactory: ((cfg: RateLimitConfig) => Limiter) | null = null;

function defaultBackend(cfg: RateLimitConfig): Limiter {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!url || !token) {
    return {
      check: async () => ({ allowed: true, remaining: cfg.max }),
    };
  }

  const redis = new Redis({ url, token });
  const window = `${Math.max(1, Math.round(cfg.windowMs / 1000))} s` as const;
  const real = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(cfg.max, window),
    analytics: false,
    prefix: `briefline:${cfg.label}`,
  });

  return {
    async check(key: string): Promise<RateLimitResult> {
      const r = await real.limit(key);
      if (r.success) {
        return { allowed: true, remaining: r.remaining };
      }
      const waitMs = Math.max(0, r.reset - Date.now());
      return { allowed: false, retryAfterSeconds: Math.ceil(waitMs / 1000) };
    },
  };
}

function getLimiter(config: RateLimitConfig): Limiter {
  const cached = limiters.get(config.label);
  if (cached) return cached;
  const factory = _backendFactory ?? defaultBackend;
  const limiter = factory(config);
  limiters.set(config.label, limiter);
  return limiter;
}

export function rateLimit(config: RateLimitConfig) {
  return async function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    // Look up the limiter per request so test-only backend swaps take
    // effect (and so we don't capture a stale limiter at module init).
    const limiter = getLimiter(config);
    const key = `${req.ip ?? 'unknown'}|${req.path}`;
    const result = await limiter.check(key);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res
        .status(429)
        .json({ error: `Too many requests. Try again in ${result.retryAfterSeconds}s.` });
      return;
    }
    next();
  };
}

/**
 * Fixed-window in-memory limiter for tests. Mirrors the original behavior
 * from before the Upstash migration so auth tests can verify the 429
 * path without external infra.
 */
export function createInMemoryLimiter(config: RateLimitConfig): Limiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    async check(key: string): Promise<RateLimitResult> {
      const now = Date.now();
      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + config.windowMs });
        return { allowed: true, remaining: config.max - 1 };
      }
      existing.count += 1;
      if (existing.count > config.max) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        return { allowed: false, retryAfterSeconds };
      }
      return { allowed: true, remaining: config.max - existing.count };
    },
  };
}
