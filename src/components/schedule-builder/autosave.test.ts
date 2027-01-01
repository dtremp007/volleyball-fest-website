import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleBuilderSnapshot } from "~/validators/schedule-builder.validators";
import { createScheduleAutosave, replaceScheduleFromServer } from "./autosave";
import { createScheduleStore, getSaveStatus, hasUnsavedChanges } from "./store";

const DEBOUNCE_MS = 1000;

/** A store with autosave whose saves are settled by hand, in order. */
function setup() {
  const store = createScheduleStore({
    events: [],
    unscheduledMatchups: [],
    matchupsByCategory: {},
  });
  const saves: {
    snapshot: ScheduleBuilderSnapshot;
    resolve: () => void;
    reject: (error: Error) => void;
  }[] = [];
  const onError = vi.fn();
  const autosave = createScheduleAutosave({
    store,
    onError,
    debounceMs: DEBOUNCE_MS,
    save: (snapshot) =>
      new Promise<void>((resolve, reject) => {
        saves.push({ snapshot, resolve, reject });
      }),
  });
  autosave.start();

  return {
    store,
    autosave,
    saves,
    onError,
    addNight: (name: string) => store.getState().addEvent(name, "2026-01-01 16:00"),
    status: () => getSaveStatus(store.getState()),
    savedNames: (index: number) => saves[index]?.snapshot.events.map((e) => e.name),
    settle: async (index: number, error?: Error) => {
      if (error) saves[index]?.reject(error);
      else saves[index]?.resolve();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createScheduleAutosave", () => {
  it("waits for edits to settle, then saves them together", async () => {
    const t = setup();
    t.addNight("One");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    t.addNight("Two");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    expect(t.saves).toHaveLength(0);
    expect(t.status()).toBe("unsaved");

    await vi.advanceTimersByTimeAsync(1);
    expect(t.savedNames(0)).toEqual(["One", "Two"]);
    expect(t.status()).toBe("saving");

    await t.settle(0);
    expect(t.status()).toBe("saved");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 10);
    expect(t.saves).toHaveLength(1);
  });

  it("does not mark an edit made mid-save as saved, and saves it next", async () => {
    const t = setup();
    t.addNight("One");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    t.addNight("Two");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 10);
    void t.autosave.flush();
    expect(t.saves).toHaveLength(1);

    await t.settle(0);
    expect(t.store.getState().savedVersion).toBe(1);
    expect(hasUnsavedChanges(t.store.getState())).toBe(true);
    expect(t.saves).toHaveLength(2);
    expect(t.savedNames(1)).toEqual(["One", "Two"]);

    await t.settle(1);
    expect(t.status()).toBe("saved");
  });

  it("keeps edits dirty after a failed save until a retry works", async () => {
    const t = setup();
    t.addNight("One");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    await t.settle(0, new Error("offline"));

    expect(t.status()).toBe("error");
    expect(hasUnsavedChanges(t.store.getState())).toBe(true);
    expect(t.onError).toHaveBeenCalledWith("Failed to save schedule: offline");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 10);
    expect(t.saves).toHaveLength(1);

    void t.autosave.flush();
    expect(t.status()).toBe("saving");
    expect(t.savedNames(1)).toEqual(["One"]);
    await t.settle(1);
    expect(t.status()).toBe("saved");
  });

  it("tries again on its own when a failed save missed newer edits", async () => {
    const t = setup();
    t.addNight("One");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    t.addNight("Two");
    await t.settle(0, new Error("offline"));
    expect(t.status()).toBe("error");

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(t.savedNames(1)).toEqual(["One", "Two"]);
  });

  it("saves pending edits when stopped, unless their last save failed", async () => {
    const pending = setup();
    pending.addNight("One");
    pending.autosave.stop();
    expect(pending.saves).toHaveLength(1);

    const failed = setup();
    failed.addNight("One");
    void failed.autosave.flush();
    await failed.settle(0, new Error("offline"));
    failed.autosave.stop();
    expect(failed.saves).toHaveLength(1);
  });
});

describe("replaceScheduleFromServer", () => {
  const generated = {
    events: [
      {
        id: "generated",
        name: "Generated",
        date: "2026-02-01 16:00",
        courts: [
          { id: "A" as const, matchups: [] },
          { id: "B" as const, matchups: [] },
        ] as ScheduleBuilderSnapshot["events"][number]["courts"],
      },
    ],
    unscheduledMatchups: [],
    matchupsByCategory: {},
  };
  const names = (t: ReturnType<typeof setup>) =>
    t.store.getState().events.map((event) => event.name);

  it("saves pending edits first, locks the board, then shows the new schedule", async () => {
    const t = setup();
    t.addNight("One");
    const mutate = vi.fn(async () => {
      t.addNight("Ignored while locked");
    });
    const done = replaceScheduleFromServer({
      ...t,
      mutate,
      load: async () => generated,
    });
    expect(t.savedNames(0)).toEqual(["One"]);
    expect(mutate).not.toHaveBeenCalled();

    await t.settle(0);
    await done;
    expect(names(t)).toEqual(["Generated"]);
    expect(t.store.getState()).toMatchObject({ lock: null, undoStack: [] });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 10);
    expect(t.saves).toHaveLength(1);
  });

  it("does not run when pending edits can't be saved", async () => {
    const t = setup();
    t.addNight("One");
    const mutate = vi.fn(async () => {});
    const done = replaceScheduleFromServer({
      ...t,
      mutate,
      load: async () => generated,
    });
    const rejected = expect(done).rejects.toThrow("couldn't be saved");
    await t.settle(0, new Error("offline"));
    await rejected;

    expect(mutate).not.toHaveBeenCalled();
    expect(names(t)).toEqual(["One"]);
    expect(t.store.getState().lock).toBeNull();
  });

  it("shows the server's schedule even when the operation fails part way", async () => {
    const t = setup();
    await expect(
      replaceScheduleFromServer({
        ...t,
        mutate: async () => {
          throw new Error("boom");
        },
        load: async () => generated,
      }),
    ).rejects.toThrow("boom");
    expect(names(t)).toEqual(["Generated"]);
    expect(t.store.getState().lock).toBeNull();
  });

  it("stays locked when the new schedule can't be loaded", async () => {
    const t = setup();
    await expect(
      replaceScheduleFromServer({
        ...t,
        mutate: async () => {},
        load: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow("Reload the page");
    t.addNight("Would overwrite the new schedule");
    expect(t.store.getState().lock).toBe("reload-required");
    expect(hasUnsavedChanges(t.store.getState())).toBe(false);
  });
});
