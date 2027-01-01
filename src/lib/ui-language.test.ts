import { describe, expect, it } from "vitest";
import { isEnglishPath } from "./ui-language";

describe("isEnglishPath", () => {
  it("is English for operator and sign-in pages", () => {
    for (const path of ["/admin", "/seasons/abc/teams", "/users", "/login", "/signup"]) {
      expect(isEnglishPath(path)).toBe(true);
    }
  });

  it("is Spanish for public pages", () => {
    for (const path of ["/", "/equipos/1", "/posiciones", "/signup-form", "/nope"]) {
      expect(isEnglishPath(path)).toBe(false);
    }
  });
});
