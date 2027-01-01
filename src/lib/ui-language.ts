// The operator area and its sign-in pages are English; everything else is es-MX.
const ENGLISH_ROOTS = [
  "admin",
  "dashboard",
  "login",
  "seasons",
  "settings",
  "signup",
  "users",
];

export function isEnglishPath(pathname: string): boolean {
  const root = pathname.split("/")[1] ?? "";
  return ENGLISH_ROOTS.includes(root);
}
