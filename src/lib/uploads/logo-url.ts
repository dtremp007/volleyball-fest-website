function parseHttpsUrl(value: string): URL | null {
  // URL parsers silently drop or rewrite these, so the stored text would differ
  // from the address that was checked.
  if (/[\s\\]/.test(value) || !URL.canParse(value)) return null;

  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password ? url : null;
}

/** Format check only, safe for the browser: no logo, or a plain https URL. */
export function isSafeLogoUrl(value: string): boolean {
  return value === "" || parseHttpsUrl(value) !== null;
}

/**
 * No logo, or a file in our own storage. Logos are fetched by the server (PDFs)
 * and by every visitor, so they must not point at other hosts.
 */
export function isStoredLogoUrl(value: string, storageUrl: string): boolean {
  if (value === "") return true;

  const url = parseHttpsUrl(value);
  const storage = parseHttpsUrl(storageUrl);
  if (!url || !storage || url.origin !== storage.origin) return false;

  const basePath = `${storage.pathname.replace(/\/+$/, "")}/`;
  return url.pathname.startsWith(basePath) && url.pathname.length > basePath.length;
}
