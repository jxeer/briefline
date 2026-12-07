import {
  __resetRateLimiterForTesting,
  createInMemoryLimiter,
  setRateLimiterBackend,
} from '../server/ratelimit.ts';

// ---------------------------------------------------------------------------
// Shared test helpers.
//
// The rate limiter is active in the test environment too — the whole point
// of the database-backed limiter is that it cannot be bypassed, so tests
// that create many accounts would otherwise trip the signup budget.
//
// Every suite installs a deterministic in-memory limiter with a high cap.
// The limiter stays switched on (so the middleware path is exercised) but
// never blocks. The dedicated rate-limit test in auth.test.ts swaps in the
// real caps for the duration of that one test.
//
// The BRIEFLINE_DB_URL pin below is a safety net: it guarantees that no
// test can ever open the developer's real ./data/briefline.sqlite, even
// if a test closes the database singleton and something calls getDb()
// afterwards.
// ---------------------------------------------------------------------------

// Pin the database to an in-memory instance for the whole test run.
process.env.BRIEFLINE_DB_URL = ':memory:';

/** Install an in-memory limiter whose cap is raised to `max`. */
export function installTestRateLimiter(max = 100_000): void {
  setRateLimiterBackend((cfg) => createInMemoryLimiter({ ...cfg, max }));
  __resetRateLimiterForTesting();
}

/**
 * Install the real caps (signup 5/hour, login 10/15min) for a test that
 * wants to exercise the 429 path.
 */
export function installStrictRateLimiter(): void {
  setRateLimiterBackend((cfg) => createInMemoryLimiter(cfg));
  __resetRateLimiterForTesting();
}
