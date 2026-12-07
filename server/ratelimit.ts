import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from './db.ts';

// ---------------------------------------------------------------------------
// Rate limiting.
//
// Three backends, chosen automatically:
//
//   1. Upstash Redis (when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
//      are set). A sliding window over a shared Redis instance. This is
//      the best option when you have an Upstash account.
//
//   2. The application database (default). A fixed window over the
//      `rate_limit_buckets` table. Serverless instances do not share
//      memory, so an in-process counter can be side-stepped by spreading
//      requests across instances; the database is shared by all of them.
//      This keeps the app self-contained — no third-party account needed.
//
//   3. The in-memory limiter below, used by tests via
//      setRateLimiterBackend() to exercise the 429 path deterministically.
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
 * middleware will use it instead of the default. Pass `null` to restore
 * the default behavior (Upstash if env vars are set, the database
 * otherwise).
 */
export function setRateLimiterBackend(factory: ((cfg: RateLimitConfig) => Limiter) | null): void {
  _backendFactory = factory;
  limiters.clear();
}

let _backendFactory: ((cfg: RateLimitConfig) => Limiter) | null = null;

function defaultBackend(cfg: RateLimitConfig): Limiter {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (url && token) {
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

  // No Upstash configured — use the shared database counters.
  return createDatabaseLimiter(cfg);
}

/**
 * Fixed-window limiter backed by the application database.
 *
 * The counter lives in `rate_limit_buckets`, so every instance of the
 * app sees the same numbers. The upsert below is a single atomic
 * statement: it resets the window when it has elapsed and increments the
 * counter otherwise, then hands back the new value via RETURNING.
 */
export function createDatabaseLimiter(cfg: RateLimitConfig): Limiter {
  return {
    async check(key: string): Promise<RateLimitResult> {
      const now = Date.now();
      const bucketKey = hashBucketKey(key);
      const windowEnd = now + cfg.windowMs;
      try {
        const result = await getDb().execute({
          sql: `
            INSERT INTO rate_limit_buckets (bucket_key, count, reset_at)
            VALUES (?, 1, ?)
            ON CONFLICT(bucket_key) DO UPDATE SET
              count = CASE WHEN rate_limit_buckets.reset_at <= ? THEN 1
                           ELSE rate_limit_buckets.count + 1 END,
              reset_at = CASE WHEN rate_limit_buckets.reset_at <= ? THEN ?
                              ELSE rate_limit_buckets.reset_at END
            RETURNING count, reset_at`,
          args: [bucketKey, windowEnd, now, now, windowEnd],
        });
        const row = result.rows[0];
        const count = Number(row?.count ?? 1);
        const resetAt = Number(row?.reset_at ?? windowEnd);
        // Fire-and-forget: the sweep must not delay the response.
        void sweepExpiredBuckets();
        if (count > cfg.max) {
          return {
            allowed: false,
            retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
          };
        }
        return { allowed: true, remaining: Math.max(0, cfg.max - count) };
      } catch (err) {
        // Fail open. A rate-limiter outage must never take the login
        // endpoint down with it — the worst case is that one window is
        // effectively unlimited.
        console.warn('[ratelimit] database limiter unavailable, allowing request:', err);
        return { allowed: true, remaining: cfg.max };
      }
    },
  };
}

/**
 * Stable, bounded key for a rate-limit bucket.
 *
 * The raw key is "<ip>|<route>", which is short, but hashing keeps the
 * table's primary key a fixed size and avoids storing IP addresses in
 * plain text.
 */
function hashBucketKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}

// ---------------------------------------------------------------------------
// Expired-bucket cleanup
// ---------------------------------------------------------------------------

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
let _lastCleanupAt = 0;

/**
 * Delete buckets whose window has elapsed.
 *
 * Runs at most once every five minutes and only when the limiter is
 * actually being used, so the table does not grow without bound.
 */
async function sweepExpiredBuckets(): Promise<void> {
  const now = Date.now();
  if (now - _lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  _lastCleanupAt = now;
  try {
    await getDb().execute({
      sql: 'DELETE FROM rate_limit_buckets WHERE reset_at <= ?',
      args: [now],
    });
  } catch {
    // Cleanup is best-effort — a failure here must not affect requests.
  }
}

export function getLimiter(config: RateLimitConfig): Limiter {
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
 * Fixed-window in-memory limiter. Used by tests to verify the 429 path
 * without depending on a database or on Redis.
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
      return { allowed: true, remaining: Math.max(0, config.max - existing.count) };
    },
  };
}
