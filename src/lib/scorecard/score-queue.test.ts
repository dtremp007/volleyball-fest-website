import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scoreCellKey, type ScoreCell } from "./model";
import { ScoreQueue, type ScoreQueueOptions } from "./score-queue";

const PREFIX = "scores:e1:";
const cell = (teamId = "a", set = 1, matchupId = "m1"): ScoreCell => ({
  matchupId,
  teamId,
  set,
  label: `${teamId}, set ${set}`,
});
const KEY = scoreCellKey(cell());

class MemoryStorage {
  readonly items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key = (index: number) => [...this.items.keys()][index] ?? null;
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => void this.items.set(key, value);
  removeItem = (key: string) => void this.items.delete(key);
}

type Request = {
  key: string;
  points: number | null;
  signal: AbortSignal;
  resolve: () => void;
  reject: (error: Error) => void;
};

function setup(
  storage: ScoreQueueOptions["storage"] = new MemoryStorage(),
  overrides: Partial<ScoreQueueOptions> = {},
) {
  const requests: Request[] = [];
  const onSettled = vi.fn();
  const queue = new ScoreQueue({
    storage,
    storagePrefix: PREFIX,
    onSettled,
    save: (target, points, signal) =>
      new Promise<void>((resolve, reject) => {
        requests.push({ key: scoreCellKey(target), points, signal, resolve, reject });
      }),
    describeError: (error) => ({
      message: (error as Error).message,
      retryable: (error as Error).message !== "refused",
    }),
    ...overrides,
  });
  const enter = (text: string, target = cell(), savedPoints: number | null = null) => {
    queue.setDraft(target, text, savedPoints);
    queue.commit(scoreCellKey(target));
  };
  const entry = (key = KEY) => queue.getSnapshot().entries.get(key);
  return { queue, requests, onSettled, enter, entry };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("saving", () => {
  it("saves a typed score and forgets it once confirmed", async () => {
    const storage = new MemoryStorage();
    const { requests, enter, entry } = setup(storage);
    enter("25");
    expect(entry()).toMatchObject({ points: 25, status: "saving" });
    expect(storage.length).toBe(1);

    requests[0].resolve();
    await flush();
    expect(entry()?.status).toBe("saved");
    expect(storage.length).toBe(0);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(entry()).toBeUndefined();
  });

  it("does not save an unchanged value", () => {
    const { queue, requests, enter } = setup();
    enter("25", cell(), 25);
    enter("", cell(), null);
    expect(requests).toHaveLength(0);
    expect(queue.getSnapshot().drafts.size).toBe(0);
  });

  it("clears a score when the input is emptied", () => {
    const { requests, enter } = setup();
    enter("", cell(), 25);
    expect(requests[0].points).toBeNull();
  });

  it("commits everything being typed when the page goes away", () => {
    const storage = new MemoryStorage();
    const { queue, requests } = setup(storage);
    queue.setDraft(cell(), "21", null);
    expect(requests).toHaveLength(0);
    queue.commitAll();
    expect(requests[0].points).toBe(21);
    expect(storage.length).toBe(1);
  });
});

describe("edits during a running save", () => {
  it("sends only the latest value, after the running save ends", async () => {
    const { requests, enter, entry } = setup();
    enter("2");
    enter("24");
    enter("25");
    expect(requests.map((request) => request.points)).toEqual([2]);

    requests[0].resolve();
    await flush();
    expect(requests.map((request) => request.points)).toEqual([2, 25]);
    expect(entry()).toMatchObject({ points: 25, baseline: 2, status: "saving" });

    requests[1].resolve();
    await flush();
    expect(entry()).toMatchObject({ points: 25, status: "saved" });
  });

  it("still sends the latest value when the running save fails", async () => {
    const { requests, enter, entry } = setup();
    enter("2");
    enter("25");
    requests[0].reject(new Error("offline"));
    await flush();
    expect(requests[1].points).toBe(25);
    expect(entry()?.status).toBe("saving");
  });

  it("runs one save at a time per matchup", async () => {
    const { requests, enter } = setup();
    enter("25", cell("a"));
    enter("20", cell("b"));
    enter("15", cell("c", 1, "m2"));
    expect(requests.map((request) => request.key)).toEqual(["m1:a:1", "m2:c:1"]);
    requests[0].resolve();
    await flush();
    expect(requests[2].key).toBe("m1:b:1");
  });
});

describe("failed saves", () => {
  it("keeps the entered value and retries it on request", async () => {
    const storage = new MemoryStorage();
    const { queue, requests, enter, entry } = setup(storage);
    enter("25", cell(), 10);
    requests[0].reject(new Error("offline"));
    await flush();
    expect(entry()).toMatchObject({
      points: 25,
      status: "failed",
      error: { message: "offline" },
    });
    expect(storage.length).toBe(1);

    queue.retry(KEY);
    expect(requests[1].points).toBe(25);
    requests[1].resolve();
    await flush();
    expect(entry()?.status).toBe("saved");
    expect(storage.length).toBe(0);
  });

  it("retries connection failures by itself, backing off", async () => {
    const { requests, enter } = setup();
    enter("25");
    requests[0].reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(2);
    requests[1].reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(3);
  });

  it("leaves refusals to the operator", async () => {
    const { queue, requests, enter, entry } = setup();
    enter("25");
    requests[0].reject(new Error("refused"));
    await vi.advanceTimersByTimeAsync(120_000);
    queue.retryAll();
    expect(requests).toHaveLength(1);
    queue.discard(KEY);
    expect(entry()).toBeUndefined();
  });

  it("fails a save that hangs, and aborts it", async () => {
    const { requests, enter, entry } = setup();
    enter("25");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(entry()?.status).toBe("failed");
    expect(requests[0].signal.aborted).toBe(true);
  });

  it("replaces a failed value with a newer one", async () => {
    const { requests, enter, entry } = setup();
    enter("25", cell(), 10);
    requests[0].reject(new Error("offline"));
    await flush();
    enter("26", cell(), 10);
    expect(requests[1].points).toBe(26);
    expect(entry()).toMatchObject({ baseline: 10, status: "saving" });
  });
});

describe("recovery after a reload", () => {
  async function reloadWithUnsaved() {
    const storage = new MemoryStorage();
    const before = setup(storage);
    before.enter("25", cell(), 10);
    before.requests[0].reject(new Error("offline"));
    await flush();
    vi.clearAllTimers();
    return { storage, ...setup(storage) };
  }

  it("sends unsaved scores again", async () => {
    const { queue, requests, entry, storage } = await reloadWithUnsaved();
    queue.restore(() => 10);
    expect(entry()).toMatchObject({ points: 25, status: "saving" });
    requests[0].resolve();
    await flush();
    expect(storage.length).toBe(0);
  });

  it("drops scores the server already has", async () => {
    const { queue, requests, entry, storage } = await reloadWithUnsaved();
    queue.restore(() => 25);
    expect(entry()).toBeUndefined();
    expect(requests).toHaveLength(0);
    expect(storage.length).toBe(0);
  });

  it("does not overwrite a score changed elsewhere unless told to", async () => {
    const { queue, requests, entry } = await reloadWithUnsaved();
    queue.restore(() => 21);
    queue.retryAll();
    expect(requests).toHaveLength(0);
    expect(entry()).toMatchObject({ points: 25, status: "failed" });
    expect(entry()?.error?.message).toContain("21");
    queue.retry(KEY);
    expect(requests[0].points).toBe(25);
  });

  it("keeps scores whose matchup left the event", async () => {
    const { queue, entry } = await reloadWithUnsaved();
    queue.restore(() => undefined);
    expect(entry()).toMatchObject({ points: 25, status: "failed" });
  });

  it("prefers what was entered since the reload", async () => {
    const { queue, requests, enter, entry } = await reloadWithUnsaved();
    enter("27", cell(), 10);
    queue.restore(() => 10);
    expect(entry()?.points).toBe(27);
    expect(requests.map((request) => request.points)).toEqual([27]);
  });

  it("ignores corrupt data and other events", () => {
    const storage = new MemoryStorage();
    storage.setItem(`${PREFIX}${KEY}`, "{nope");
    storage.setItem("scores:e2:m1:a:1", "{}");
    const { queue } = setup(storage);
    queue.restore(() => null);
    expect(queue.getSnapshot().entries.size).toBe(0);
    expect([...storage.items.keys()]).toEqual(["scores:e2:m1:a:1"]);
  });
});

it("keeps working when storage is blocked", async () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  const { queue, requests, enter, entry } = setup({
    length: 1,
    key: blocked,
    getItem: blocked,
    setItem: blocked,
    removeItem: blocked,
  });
  queue.restore(() => null);
  enter("25");
  requests[0].resolve();
  await flush();
  expect(entry()?.status).toBe("saved");
});

it("settles once per burst of saves", async () => {
  const { queue, requests, enter, onSettled } = setup();
  enter("25", cell("a"));
  enter("20", cell("b"));
  requests[0].resolve();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(onSettled).not.toHaveBeenCalled();

  const unsubscribe = queue.subscribe(() => {});
  requests[1].resolve();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(onSettled).toHaveBeenCalledExactlyOnceWith({ observed: true });
  unsubscribe();
});
