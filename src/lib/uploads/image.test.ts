import { describe, expect, it } from "vitest";
import { detectImageType, isAllowedImageType } from "./image";

const text = (value: string) => new TextEncoder().encode(value);

describe("image validation", () => {
  it("detects PNG, JPEG and WebP from their bytes", () => {
    expect(
      detectImageType(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      ),
    ).toBe("image/png");
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectImageType(text("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  });

  it("rejects SVG, GIF, HTML, other RIFF files and truncated input", () => {
    for (const payload of [
      "<svg xmlns='http://www.w3.org/2000/svg'/>",
      "GIF89a",
      "<!doctype html>",
      "RIFF\0\0\0\0WAVEfmt ",
      "RIFF",
      "",
    ]) {
      expect(detectImageType(text(payload))).toBeNull();
    }
  });

  it("allows only the listed MIME types", () => {
    expect(isAllowedImageType("image/webp")).toBe(true);
    expect(isAllowedImageType("image/svg+xml")).toBe(false);
    expect(isAllowedImageType("image/gif")).toBe(false);
  });
});
