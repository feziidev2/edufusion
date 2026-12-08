import "server-only";

/**
 * Tiny in-memory, fixed-window rate limiter for single-instance deployments.
 * Deliberately no dependency: a fixed window with a periodic sweep is enough
 * to stop password brute force; swap for Redis if you ever run multi-instance.
 */
type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 5;
const MAX_TRACKED_BUCKETS = 10_000;
const SWEEP_INTERVAL_MS = 60 * 1000;

let lastSweep = 0;

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

/** Extracts a best-effort client IP from proxy headers, falling back to a shared bucket. */
export function clientIpFrom(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export function rateLimit(key: string, max = MAX_ATTEMPTS, windowMs = WINDOW_MS): RateLimitResult {
  const now = Date.now();
  if (now - lastSweep > SWEEP_INTERVAL_MS || buckets.size > MAX_TRACKED_BUCKETS) {
    for (const [k, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(k);
    lastSweep = now;
  }

  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: max - 1, retryAfterSeconds: 0 };
  }

  if (bucket.count >= max) {
    return { allowed: false, remaining: 0, retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000) };
  }

  bucket.count += 1;
  return { allowed: true, remaining: max - bucket.count, retryAfterSeconds: 0 };
}

/** Clears one bucket, e.g. after a successful login so it doesn't eat an attempt. */
export function resetRateLimit(key: string) {
  buckets.delete(key);
}

/** Test hook: clear all buckets between tests. */
export function resetRateLimiter() {
  buckets.clear();
  lastSweep = 0;
}
