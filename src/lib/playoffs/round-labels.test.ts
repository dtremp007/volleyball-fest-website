import { expect, it } from "vitest";
import { getEnglishMatchupLabel } from "./round-labels";

it("translates the stored third-place label and keeps the rest", () => {
  expect(getEnglishMatchupLabel("Tercer Lugar")).toBe("Third Place");
  expect(getEnglishMatchupLabel("Semifinal 1")).toBe("Semifinal 1");
});
