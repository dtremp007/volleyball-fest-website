/**
 * Headers an SSR tRPC call passes on from the incoming page request. `host` is
 * left out on purpose: fetch sets it from the target URL.
 */
const FORWARDED_HEADERS = [
  "cookie",
  "authorization",
  "x-forwarded-for",
  "x-forwarded-proto",
] as const;

export function pickForwardedHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(
    FORWARDED_HEADERS.flatMap((name) => {
      const value = headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
}
