import { describe, expect, it } from "vitest";

import { signupFormSchema } from "~/validators/signup-form.validators";
import { isSafeLogoUrl, isStoredLogoUrl } from "./logo-url";

const STORAGE = "https://cdn.example.com";

describe("isSafeLogoUrl", () => {
  it.each(["", "https://cdn.example.com/uploads/a.png"])("accepts %j", (value) => {
    expect(isSafeLogoUrl(value)).toBe(true);
  });

  it.each([
    "http://cdn.example.com/a.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "file:///etc/passwd",
    "/uploads/a.png",
    "//cdn.example.com/a.png",
    "https://user:pass@cdn.example.com/a.png",
    " https://cdn.example.com/a.png",
    "not a url",
  ])("rejects %j", (value) => {
    expect(isSafeLogoUrl(value)).toBe(false);
  });
});

describe("isStoredLogoUrl", () => {
  it.each(["", `${STORAGE}/uploads/a.png`])("accepts %j", (value) => {
    expect(isStoredLogoUrl(value, STORAGE)).toBe(true);
  });

  it.each([
    "https://evil.example/uploads/a.png",
    "https://cdn.example.com.evil.example/a.png",
    "https://cdn.example.com@evil.example/a.png",
    "https://cdn.example.com:8443/a.png",
    "http://cdn.example.com/uploads/a.png",
    "http://169.254.169.254/latest/meta-data",
    "https://localhost/a.png",
    "https:\\\\cdn.example.com\\a.png",
    STORAGE,
    `${STORAGE}/`,
  ])("rejects %j", (value) => {
    expect(isStoredLogoUrl(value, STORAGE)).toBe(false);
  });

  it("stays inside the storage path when there is one", () => {
    const storage = `${STORAGE}/bucket`;
    expect(isStoredLogoUrl(`${storage}/uploads/a.png`, storage)).toBe(true);
    expect(isStoredLogoUrl(`${STORAGE}/bucket-2/a.png`, storage)).toBe(false);
    expect(isStoredLogoUrl(`${storage}/../other/a.png`, storage)).toBe(false);
    expect(isStoredLogoUrl(`${storage}/%2e%2e/other/a.png`, storage)).toBe(false);
  });

  it("accepts what the upload endpoint builds from a base with a trailing slash", () => {
    const storage = `${STORAGE}/`;
    expect(isStoredLogoUrl(`${storage}/uploads/a.png`, storage)).toBe(true);
  });
});

describe("signupFormSchema logoUrl", () => {
  const { logoUrl } = signupFormSchema.shape;

  it("allows no logo and https URLs only", () => {
    expect(logoUrl.safeParse("").success).toBe(true);
    expect(logoUrl.safeParse(`${STORAGE}/uploads/a.png`).success).toBe(true);
    expect(logoUrl.safeParse("http://169.254.169.254/").success).toBe(false);
  });
});
