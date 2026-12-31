import { createHash, timingSafeEqual } from "node:crypto";
import { encodeInviteCode } from "~/lib/auth/signup-invite";

export const EMAIL_SIGNUP_PATH = "/sign-up/email";

/**
 * The only Better Auth endpoints that may create users: email signup (invite
 * code checked in `hooks.before`) and admin user creation (permission checked
 * by the admin plugin). Anything else, notably OAuth, is rejected.
 */
const USER_CREATION_PATHS = new Set([EMAIL_SIGNUP_PATH, "/admin/create-user"]);

export function canCreateUserFrom(path: string | undefined): boolean {
  return path !== undefined && USER_CREATION_PATHS.has(path);
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Fails closed: without a configured code, no invite is valid. */
export function isValidInviteHeader(
  header: string | null | undefined,
  expectedCode: string | undefined,
): boolean {
  if (!header || !expectedCode?.trim()) return false;
  return timingSafeEqual(digest(header), digest(encodeInviteCode(expectedCode)));
}
