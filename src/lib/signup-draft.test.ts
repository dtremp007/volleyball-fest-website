import { describe, expect, it } from "vitest";
import { parseSignupDraft, serializeSignupDraft, type SignupDraft } from "./signup-draft";

const defaults: SignupDraft = {
  name: "",
  categoryId: "cat-1",
  logoUrl: "",
  captainName: "",
  captainPhone: "",
  coCaptainName: "",
  coCaptainPhone: "",
  players: [{ name: "", jerseyNumber: "", positionId: "pos-1" }],
  unavailableDates: ["", ""],
};

const options = { categoryIds: ["cat-1"], positionIds: ["pos-1"] };

describe("signup draft", () => {
  it("stores nothing for an untouched form", () => {
    expect(serializeSignupDraft(defaults, defaults)).toBeNull();
  });

  it("round-trips values without the consent fields", () => {
    const values = { ...defaults, name: "Los Clavados", acceptTerms: true };
    const raw = serializeSignupDraft(values, defaults);
    expect(raw).not.toContain("acceptTerms");
    expect(parseSignupDraft(raw, options)?.name).toBe("Los Clavados");
  });

  it("replaces categories and positions that no longer exist", () => {
    const raw = JSON.stringify({
      ...defaults,
      categoryId: "gone",
      players: [{ name: "Ana", jerseyNumber: "7", positionId: "gone" }],
    });
    const draft = parseSignupDraft(raw, options);
    expect(draft?.categoryId).toBe("cat-1");
    expect(draft?.players[0]?.positionId).toBe("pos-1");
  });

  it("ignores unreadable drafts", () => {
    expect(parseSignupDraft("{oops", options)).toBeNull();
    expect(parseSignupDraft(JSON.stringify({ name: 1 }), options)).toBeNull();
  });
});
