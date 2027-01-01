import { describe, expect, it } from "vitest";
import { createRateLimiter, getClientIp } from "./rate-limit";

describe("createRateLimiter", () => {
  it("blocks past the limit and recovers as the window slides", () => {
    const check = createRateLimiter({ limit: 2, windowMs: 10_000 });

    expect(check("a", 0)).toEqual({ allowed: true });
    expect(check("a", 4_000)).toEqual({ allowed: true });
    expect(check("a", 5_000)).toEqual({ allowed: false, retryAfterSeconds: 5 });
    expect(check("a", 10_000)).toEqual({ allowed: true });
    expect(check("a", 10_001)).toEqual({ allowed: false, retryAfterSeconds: 4 });
  });

  it("tracks keys independently", () => {
    const check = createRateLimiter({ limit: 1, windowMs: 1_000 });

    expect(check("a", 0).allowed).toBe(true);
    expect(check("b", 0).allowed).toBe(true);
    expect(check("a", 1).allowed).toBe(false);
  });

  it("evicts the longest-idle key when full", () => {
    const check = createRateLimiter({ limit: 1, windowMs: 1_000, maxKeys: 2 });
    check("a", 0);
    check("b", 0);
    check("a", 1);
    check("c", 2);

    expect(check("a", 3).allowed).toBe(false);
    expect(check("b", 3).allowed).toBe(true);
  });
});

it("reads the client IP from x-forwarded-for", () => {
  expect(getClientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe(
    "203.0.113.7",
  );
  expect(getClientIp(new Headers())).toBe("unknown");
});
