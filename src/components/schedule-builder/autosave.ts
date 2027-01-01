import { toScheduleBuilderSnapshot } from "~/lib/schedule/builder-state";
import type { ScheduleBuilderSnapshot } from "~/validators/schedule-builder.validators";
import {
  hasUnsavedChanges,
  type ScheduleStore,
  type ScheduleStoreInitialState,
} from "./store";
import { AUTOSAVE_DEBOUNCE_MS } from "./utils";

export type ScheduleAutosave = {
  /** Save after edits settle. Safe to call again after `stop`. */
  start: () => void;
  /** Stop watching for edits, saving what is pending unless its last save failed. */
  stop: () => void;
  /**
   * Save now, including edits made while a save is in flight. Never rejects: check
   * `hasUnsavedChanges` afterwards to see whether it worked.
   */
  flush: () => Promise<void>;
};

type ScheduleAutosaveOptions = {
  store: ScheduleStore;
  save: (snapshot: ScheduleBuilderSnapshot) => Promise<void>;
  onError?: (message: string) => void;
  debounceMs?: number;
};

/** Debounced autosave with at most one request in flight. */
export function createScheduleAutosave({
  store,
  save,
  onError,
  debounceMs = AUTOSAVE_DEBOUNCE_MS,
}: ScheduleAutosaveOptions): ScheduleAutosave {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let unsubscribe: (() => void) | null = null;

  const cancelTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    cancelTimer();
    timer = setTimeout(() => void flush(), debounceMs);
  };

  /** Save until the server has the latest edit. Resolves to the version that failed. */
  const saveUntilClean = async (): Promise<number | null> => {
    while (hasUnsavedChanges(store.getState())) {
      const {
        events,
        unscheduledMatchups,
        editVersion: versionBeingSaved,
      } = store.getState();
      store.getState().saveStarted();

      try {
        await save(toScheduleBuilderSnapshot(events, unscheduledMatchups));
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? `Failed to save schedule: ${error.message}`
            : "Failed to save schedule";
        store.getState().saveFailed(message);
        onError?.(message);
        return versionBeingSaved;
      }
      store.getState().saveSucceeded(versionBeingSaved);
    }
    return null;
  };

  const flush = () => {
    cancelTimer();
    running ??= saveUntilClean().then((failedVersion) => {
      running = null;
      // A failed save waits for Retry, but edits it didn't include get their own try.
      const state = store.getState();
      if (
        unsubscribe &&
        hasUnsavedChanges(state) &&
        state.editVersion !== failedVersion
      ) {
        schedule();
      }
    });
    return running;
  };

  return {
    start: () => {
      unsubscribe ??= store.subscribe((state, previous) => {
        if (state.editVersion === previous.editVersion || running) return;
        schedule();
      });
    },
    stop: () => {
      unsubscribe?.();
      unsubscribe = null;
      cancelTimer();
      if (store.getState().saveError === null) void flush();
    },
    flush,
  };
}

type ReplaceScheduleOptions = {
  store: ScheduleStore;
  autosave: ScheduleAutosave;
  /** Server operation that rewrites the saved schedule. */
  mutate: () => Promise<void>;
  /** Read the saved schedule back. */
  load: () => Promise<ScheduleStoreInitialState>;
};

/**
 * Run a server operation that rewrites the schedule, then show the result. Pending
 * edits are saved first and the board is locked meanwhile, so autosave can't put the
 * old schedule back on top of the new one.
 */
export async function replaceScheduleFromServer({
  store,
  autosave,
  mutate,
  load,
}: ReplaceScheduleOptions): Promise<void> {
  const { setLock, init } = store.getState();
  if (store.getState().lock) throw new Error("The schedule is already being updated.");

  setLock("replacing");
  await autosave.flush();
  if (hasUnsavedChanges(store.getState())) {
    setLock(null);
    throw new Error("Your latest changes couldn't be saved. Retry saving first.");
  }

  let mutationError: unknown = null;
  try {
    await mutate();
  } catch (error) {
    mutationError = error ?? new Error("Failed to update the schedule");
  }

  // Reload even after a failure: it may have been applied in part.
  let next: ScheduleStoreInitialState;
  try {
    next = await load();
  } catch {
    setLock("reload-required");
    throw new Error("Couldn't load the updated schedule. Reload the page to continue.");
  }

  init(next);
  setLock(null);
  if (mutationError) throw mutationError;
}
