import { describe, expect, it } from "vitest";
import { canCreateUserFrom, isValidInviteHeader } from "./signup-guard";
import { encodeInviteCode } from "./signup-invite";

describe("isValidInviteHeader", () => {
  it("accepts the configured code, including non-ASCII codes", () => {
    expect(isValidInviteHeader(encodeInviteCode("liga 2026"), "liga 2026")).toBe(true);
    expect(isValidInviteHeader(encodeInviteCode(" contraseña "), "contraseña")).toBe(
      true,
    );
  });

  it("rejects wrong or missing codes", () => {
    expect(isValidInviteHeader("wrong", "secret")).toBe(false);
    expect(isValidInviteHeader("", "secret")).toBe(false);
    expect(isValidInviteHeader(null, "secret")).toBe(false);
  });

  it("rejects everything when no code is configured", () => {
    expect(isValidInviteHeader("anything", undefined)).toBe(false);
    expect(isValidInviteHeader("", "")).toBe(false);
    expect(isValidInviteHeader("%20", " ")).toBe(false);
  });
});

describe("canCreateUserFrom", () => {
  it("allows invited signup and admin creation only", () => {
    expect(canCreateUserFrom("/sign-up/email")).toBe(true);
    expect(canCreateUserFrom("/admin/create-user")).toBe(true);
    expect(canCreateUserFrom("/callback/:id")).toBe(false);
    expect(canCreateUserFrom("/sign-in/social")).toBe(false);
    expect(canCreateUserFrom(undefined)).toBe(false);
  });
});
