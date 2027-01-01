import { parseScore, scoreCellKey, type ScoreCell } from "./model";

export type ScoreSaveError = {
  message: string;
  /** Worth retrying unattended (no connection, timeout) rather than a server refusal. */
  retryable: boolean;
  /** Refused because saving would erase other scores. `overwrite` saves it anyway. */
  overwritable?: boolean;
};

export type ScoreEntry = {
  cell: ScoreCell;
  /** The latest value the operator entered. `null` clears the score. */
  points: number | null;
  /** What the server was known to hold before this edit. */
  baseline: number | null;
  status: "pending" | "saving" | "saved" | "failed";
  error?: ScoreSaveError;
  /** The operator agreed to erase other scores. Covers a single attempt. */
  forceOverwrite?: boolean;
};

export type ScoreQueueSnapshot = {
  /** Text being typed and not committed yet, by cell key. */
  drafts: ReadonlyMap<string, string>;
  /** Committed edits the server data does not reflect yet, by cell key. */
  entries: ReadonlyMap<string, ScoreEntry>;
};

export const EMPTY_SCORE_QUEUE_SNAPSHOT: ScoreQueueSnapshot = {
  drafts: new Map(),
  entries: new Map(),
};

export type ScoreSaveOptions = { signal: AbortSignal; forceOverwrite: boolean };

export type ScoreQueueOptions = {
  /** Rejects when the score was not saved. Must ignore late results once aborted. */
  save: (
    cell: ScoreCell,
    points: number | null,
    options: ScoreSaveOptions,
  ) => Promise<void>;
  describeError: (error: unknown) => ScoreSaveError;
  /** Runs once saves have gone quiet, after at least one succeeded. */
  onSettled?: (info: { observed: boolean }) => void;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> | null;
  /** Unique per scorecard event. */
  storagePrefix: string;
  timeoutMs?: number;
  settleMs?: number;
  savedMs?: number;
  retryMs?: number;
  maxRetryMs?: number;
};

type Draft = { cell: ScoreCell; text: string; savedPoints: number | null };
type StoredEntry = Pick<ScoreEntry, "cell" | "points" | "baseline">;

const isPoints = (value: unknown): value is number | null =>
  value === null || (Number.isInteger(value) && (value as number) >= 0);

function parseStoredEntry(raw: string | null): StoredEntry | null {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<StoredEntry> | null;
    const cell = value?.cell;
    if (
      !value ||
      !isPoints(value.points) ||
      !isPoints(value.baseline) ||
      typeof cell?.matchupId !== "string" ||
      typeof cell.teamId !== "string" ||
      typeof cell.label !== "string" ||
      !Number.isInteger(cell.set)
    ) {
      return null;
    }
    return { cell, points: value.points, baseline: value.baseline };
  } catch {
    return null;
  }
}

const formatPoints = (points: number | null) => (points === null ? "no score" : points);

/**
 * Holds every score the operator entered until the server confirms it.
 *
 * Saves run one at a time per matchup, so a newer value is only sent once the older
 * request is over, and playoff advancement is computed from settled scores.
 * Unconfirmed scores are mirrored to storage, one key per cell, to survive a reload.
 */
export class ScoreQueue {
  readonly #options: ScoreQueueOptions;
  readonly #drafts = new Map<string, Draft>();
  readonly #entries = new Map<string, ScoreEntry>();
  readonly #busyMatchups = new Set<string>();
  readonly #listeners = new Set<() => void>();
  #snapshot = EMPTY_SCORE_QUEUE_SNAPSHOT;
  #restored = false;
  #needsSettle = false;
  #settleTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #retryDelay: number;

  constructor(options: ScoreQueueOptions) {
    this.#options = options;
    this.#retryDelay = options.retryMs ?? 5_000;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = () => this.#snapshot;

  /** Records typing. Nothing is sent until `commit`. */
  setDraft(cell: ScoreCell, text: string, savedPoints: number | null) {
    this.#drafts.set(scoreCellKey(cell), { cell, text, savedPoints });
    this.#emit();
  }

  discardDraft(key: string) {
    if (this.#drafts.delete(key)) this.#emit();
  }

  /** Queues the typed value for saving, if it differs from what is already there. */
  commit(key: string) {
    const draft = this.#drafts.get(key);
    if (!draft) return;
    this.#drafts.delete(key);

    const points = parseScore(draft.text);
    const existing = this.#entries.get(key);
    const unsaved = existing && existing.status !== "saved" ? existing : undefined;
    if (points === (existing ? existing.points : draft.savedPoints)) {
      this.#emit();
      return;
    }

    this.#put(key, {
      cell: draft.cell,
      points,
      baseline: unsaved ? unsaved.baseline : (existing?.points ?? draft.savedPoints),
      // The running save picks up the new value when it finishes.
      status: unsaved?.status === "saving" ? "saving" : "pending",
    });
    this.#emit();
    this.#pump(draft.cell.matchupId);
  }

  commitAll() {
    for (const key of [...this.#drafts.keys()]) this.commit(key);
  }

  /** Sends one failed score again, overwriting whatever the server has. */
  retry(key: string) {
    this.#resend(key, false);
  }

  /** Saves a score refused as `overwritable`, erasing the scores that depend on it. */
  overwrite(key: string) {
    if (this.#entries.get(key)?.error?.overwritable) this.#resend(key, true);
  }

  #resend(key: string, forceOverwrite: boolean) {
    const entry = this.#entries.get(key);
    if (entry?.status !== "failed") return;
    this.#entries.set(key, {
      ...entry,
      status: "pending",
      error: undefined,
      forceOverwrite,
    });
    this.#emit();
    this.#pump(entry.cell.matchupId);
  }

  /** Sends failed scores again, leaving out refusals that need a decision per score. */
  retryAll() {
    for (const [key, entry] of [...this.#entries]) {
      if (entry.error?.retryable) this.retry(key);
    }
  }

  /** Gives up on a failed score and goes back to the server's value. */
  discard(key: string) {
    if (this.#entries.get(key)?.status !== "failed") return false;
    this.#entries.delete(key);
    this.#unpersist(key);
    this.#emit();
    return true;
  }

  /**
   * Brings back scores left unsaved by a previous page load. Anything changed on the
   * server in the meantime waits for the operator instead of being overwritten.
   */
  restore(getServerPoints: (key: string) => number | null | undefined) {
    if (this.#restored) return;
    this.#restored = true;

    const matchupIds = new Set<string>();
    for (const storageKey of this.#storedKeys()) {
      const key = storageKey.slice(this.#options.storagePrefix.length);
      if (this.#entries.has(key)) continue;

      const stored = parseStoredEntry(this.#read(storageKey));
      if (!stored || scoreCellKey(stored.cell) !== key) {
        this.#unpersist(key);
        continue;
      }

      const server = getServerPoints(key);
      if (server === stored.points) {
        this.#unpersist(key);
        continue;
      }

      if (server === stored.baseline) {
        this.#entries.set(key, { ...stored, status: "pending" });
        matchupIds.add(stored.cell.matchupId);
      } else {
        const message =
          server === undefined
            ? "This matchup or team is no longer on this event."
            : `Changed elsewhere. The server now has ${formatPoints(server)}.`;
        this.#entries.set(key, {
          ...stored,
          status: "failed",
          error: { message, retryable: false },
        });
      }
    }

    this.#emit();
    for (const matchupId of matchupIds) this.#pump(matchupId);
  }

  #pump(matchupId: string) {
    if (this.#busyMatchups.has(matchupId)) return;
    for (const [key, entry] of this.#entries) {
      if (entry.cell.matchupId === matchupId && entry.status === "pending") {
        void this.#send(key, entry);
        return;
      }
    }
  }

  async #send(key: string, { cell, points: sent, forceOverwrite = false }: ScoreEntry) {
    this.#busyMatchups.add(cell.matchupId);
    // Consent is used up here. By the time a lost connection is back, later games may
    // hold scores the operator never agreed to erase, so the server gets to ask again.
    this.#update(key, { status: "saving", error: undefined, forceOverwrite: false });

    let error: ScoreSaveError | undefined;
    try {
      await this.#saveWithTimeout(cell, sent, forceOverwrite);
    } catch (cause) {
      error = this.#options.describeError(cause);
    }

    this.#busyMatchups.delete(cell.matchupId);
    const isLatest = this.#entries.get(key)?.points === sent;

    if (!error) {
      this.#needsSettle = true;
      this.#resetRetry();
      if (isLatest) {
        this.#unpersist(key);
        this.#update(key, { status: "saved", baseline: sent });
        this.#forgetSavedLater(key);
      } else {
        this.#update(key, { status: "pending", baseline: sent });
        this.#persist(key);
      }
      // The scores other refusals were protecting may be gone now.
      if (forceOverwrite) this.#retryOverwritable();
    } else if (isLatest) {
      this.#update(key, { status: "failed", error });
      if (error.retryable) this.#scheduleRetry();
    } else {
      // A newer value is waiting, and it gets its own attempt.
      this.#update(key, { status: "pending" });
    }

    this.#pump(cell.matchupId);
    this.#scheduleSettle();
  }

  #retryOverwritable() {
    for (const [key, entry] of [...this.#entries]) {
      if (entry.error?.overwritable) this.retry(key);
    }
  }

  async #saveWithTimeout(
    cell: ScoreCell,
    points: number | null,
    forceOverwrite: boolean,
  ) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Timed out"));
        controller.abort();
      }, this.#options.timeoutMs ?? 15_000);
    });
    try {
      const { signal } = controller;
      await Promise.race([
        this.#options.save(cell, points, { signal, forceOverwrite }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  #forgetSavedLater(key: string) {
    const saved = this.#entries.get(key);
    setTimeout(() => {
      if (this.#entries.get(key) !== saved) return;
      this.#entries.delete(key);
      this.#emit();
    }, this.#options.savedMs ?? 2_000);
  }

  #scheduleRetry() {
    if (this.#retryTimer) return;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      this.retryAll();
    }, this.#retryDelay);
    this.#retryDelay = Math.min(this.#retryDelay * 2, this.#options.maxRetryMs ?? 60_000);
  }

  #resetRetry() {
    this.#retryDelay = this.#options.retryMs ?? 5_000;
  }

  #scheduleSettle() {
    clearTimeout(this.#settleTimer);
    if (!this.#needsSettle) return;
    this.#settleTimer = setTimeout(() => {
      // Still saving: the last save to finish schedules this again.
      if (this.#busyMatchups.size > 0) return;
      this.#needsSettle = false;
      this.#options.onSettled?.({ observed: this.#listeners.size > 0 });
    }, this.#options.settleMs ?? 1_500);
  }

  #put(key: string, entry: ScoreEntry) {
    this.#entries.set(key, entry);
    this.#persist(key);
  }

  #update(key: string, patch: Partial<ScoreEntry>) {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#entries.set(key, { ...entry, ...patch });
    this.#emit();
  }

  #emit() {
    this.#snapshot = {
      drafts: new Map([...this.#drafts].map(([key, draft]) => [key, draft.text])),
      entries: new Map(this.#entries),
    };
    for (const listener of this.#listeners) listener();
  }

  // Storage can be full or blocked. The queue then still works for this page load.

  #persist(key: string) {
    const entry = this.#entries.get(key);
    if (!entry) return;
    const stored: StoredEntry = {
      cell: entry.cell,
      points: entry.points,
      baseline: entry.baseline,
    };
    try {
      this.#options.storage?.setItem(
        this.#options.storagePrefix + key,
        JSON.stringify(stored),
      );
    } catch {
      // See above.
    }
  }

  #unpersist(key: string) {
    try {
      this.#options.storage?.removeItem(this.#options.storagePrefix + key);
    } catch {
      // See above.
    }
  }

  #read(storageKey: string) {
    try {
      return this.#options.storage?.getItem(storageKey) ?? null;
    } catch {
      return null;
    }
  }

  #storedKeys() {
    const { storage, storagePrefix } = this.#options;
    const keys: string[] = [];
    try {
      for (let index = 0; index < (storage?.length ?? 0); index += 1) {
        const key = storage?.key(index);
        if (key?.startsWith(storagePrefix)) keys.push(key);
      }
    } catch {
      return [];
    }
    return keys;
  }
}
