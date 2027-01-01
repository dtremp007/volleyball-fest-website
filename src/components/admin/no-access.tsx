import { SignOutButton } from "~/components/sign-out-button";

/** Shown to signed-in users whose role is missing or unknown. */
export function NoAccess({ email }: { email?: string | null }) {
  return (
    <main className="bg-background mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center gap-4 px-4 py-24 text-center">
      <h1 className="text-2xl font-semibold">No access</h1>
      <p className="text-muted-foreground">
        {email ? `${email} doesn't` : "Your account doesn't"} have permission to use the
        admin area. Contact a league admin to get access.
      </p>
      <SignOutButton variant="outline" />
    </main>
  );
}
