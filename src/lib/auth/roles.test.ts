import { describe, expect, it } from "vitest";
import {
  adminRules,
  deniedRules,
  rulesForRole,
  scorekeeperRules,
} from "~/lib/permix/permissions";
import { DEFAULT_USER_ROLE, isAdminRole, parseUserRole } from "./roles";

const unknownRoles = [undefined, null, "", "user", "Admin", "admin,scorekeeper", 1, {}];

describe("user roles", () => {
  it("parses known roles", () => {
    expect(parseUserRole("admin")).toBe("admin");
    expect(parseUserRole("scorekeeper")).toBe("scorekeeper");
  });

  it.each(unknownRoles)("gives unknown role %j no permissions", (role) => {
    expect(parseUserRole(role)).toBeNull();
    expect(isAdminRole(role)).toBe(false);
    expect(rulesForRole(parseUserRole(role))).toBe(deniedRules);
  });

  it("maps roles to their rules", () => {
    expect(rulesForRole("admin")).toBe(adminRules);
    expect(rulesForRole("scorekeeper")).toBe(scorekeeperRules);
  });

  it("does not default new users to admin", () => {
    expect(DEFAULT_USER_ROLE).toBe("scorekeeper");
  });
});
