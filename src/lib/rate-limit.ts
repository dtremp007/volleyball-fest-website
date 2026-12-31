type RateLimiterOptions = {
  limit: number;
  windowMs: number;
  /** Bounds memory use; the longest-idle keys are dropped first. */
  maxKeys?: number;
};

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

/**
 * In-memory sliding window. State is per server instance, so on serverless it
 * slows abuse down rather than enforcing an exact global limit.
 */
export function createRateLimiter({
  limit,
  windowMs,
  maxKeys = 10_000,
}: RateLimiterOptions) {
  const hitsByKey = new Map<string, number[]>();

  return function check(key: string, now = Date.now()): RateLimitResult {
    const hits = (hitsByKey.get(key) ?? []).filter((hit) => hit > now - windowMs);
    const allowed = hits.length < limit;
    if (allowed) hits.push(now);

    // Re-insert so Map order tracks recency.
    hitsByKey.delete(key);
    hitsByKey.set(key, hits);
    if (hitsByKey.size > maxKeys) {
      const [oldestKey] = hitsByKey.keys();
      hitsByKey.delete(oldestKey);
    }

    if (allowed) return { allowed: true };
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((hits[0] + windowMs - now) / 1000),
    };
  };
}

/** Vercel overwrites `x-forwarded-for`, so its first entry is the real client. */
export function getClientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}
