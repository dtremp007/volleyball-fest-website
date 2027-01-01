import { z } from "zod";

// Consent checkboxes are deliberately not stored: they are accepted on each submission.
const draftSchema = z.object({
  name: z.string(),
  categoryId: z.string(),
  logoUrl: z.string(),
  captainName: z.string(),
  captainPhone: z.string(),
  coCaptainName: z.string(),
  coCaptainPhone: z.string(),
  players: z
    .array(
      z.object({ name: z.string(), jerseyNumber: z.string(), positionId: z.string() }),
    )
    .min(1),
  unavailableDates: z.array(z.string()).length(2),
  comingFrom: z.string().optional(),
  notes: z.string().optional(),
});

export type SignupDraft = z.infer<typeof draftSchema>;

const storageKey = (seasonId: string) => `volleyball-fest:signup-draft:${seasonId}`;

/** Reads a stored draft, replacing categories and positions that no longer exist. */
export function parseSignupDraft(
  raw: string | null,
  options: { categoryIds: string[]; positionIds: string[] },
): SignupDraft | null {
  if (!raw) return null;
  try {
    const parsed = draftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const keepKnown = (id: string, known: string[]) =>
      known.includes(id) ? id : (known[0] ?? "");
    return {
      ...parsed.data,
      categoryId: keepKnown(parsed.data.categoryId, options.categoryIds),
      players: parsed.data.players.map((player) => ({
        ...player,
        positionId: keepKnown(player.positionId, options.positionIds),
      })),
    };
  } catch {
    return null;
  }
}

/** Returns null when there is nothing worth keeping (the form is untouched). */
export function serializeSignupDraft(
  values: SignupDraft,
  defaults: SignupDraft,
): string | null {
  // Parsing drops the consent fields and anything else the draft does not hold.
  const draft = JSON.stringify(draftSchema.strip().safeParse(values).data);
  const empty = JSON.stringify(draftSchema.strip().safeParse(defaults).data);
  return draft === empty ? null : draft;
}

// Storage can be unavailable (private mode, blocked site data); the form still works.
export function readSignupDraft(
  seasonId: string,
  options: { categoryIds: string[]; positionIds: string[] },
) {
  try {
    return parseSignupDraft(localStorage.getItem(storageKey(seasonId)), options);
  } catch {
    return null;
  }
}

export function writeSignupDraft(
  seasonId: string,
  values: SignupDraft,
  defaults: SignupDraft,
) {
  try {
    const draft = serializeSignupDraft(values, defaults);
    if (draft === null) localStorage.removeItem(storageKey(seasonId));
    else localStorage.setItem(storageKey(seasonId), draft);
  } catch {
    // Nothing to do: the draft is a convenience.
  }
}

export function clearSignupDraft(seasonId: string) {
  try {
    localStorage.removeItem(storageKey(seasonId));
  } catch {
    // Nothing to do: the draft is a convenience.
  }
}
