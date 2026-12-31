// Imported by the client bundle: keep `~/env/server` out of this module.
export function getUrl() {
  const base = (() => {
    if (typeof window !== "undefined") return "";

    return process.env.VITE_BASE_URL || "http://localhost:3000";
  })();

  return `${base}/api/trpc`;
}
