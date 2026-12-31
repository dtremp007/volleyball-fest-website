export const USER_ROLES = ["admin", "scorekeeper"] as const;

export type UserRole = (typeof USER_ROLES)[number];

/** Least-privileged role, given to every newly created user. */
export const DEFAULT_USER_ROLE: UserRole = "scorekeeper";

/** Returns `null` (no permissions) for missing or unknown roles. */
export function parseUserRole(role: unknown): UserRole | null {
  return USER_ROLES.find((known) => known === role) ?? null;
}

export function isAdminRole(role: unknown): boolean {
  return parseUserRole(role) === "admin";
}
