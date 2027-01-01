// Shared by the signup form and the server. Never import the invite code here.
export const SIGNUP_INVITE_HEADER = "x-signup-invite-code";

/** Header values must be ASCII, so the code travels URI-encoded. */
export function encodeInviteCode(code: string): string {
  return encodeURIComponent(code.trim());
}
