import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  adjacentCellKey,
  scoreCellKey,
  scoreEntryOrder,
  type ScoreCell,
  type ScorecardMatchup,
} from "~/lib/scorecard/model";
import {
  EMPTY_SCORE_QUEUE_SNAPSHOT,
  ScoreQueue,
  type ScoreSaveError,
} from "~/lib/scorecard/score-queue";

/** Refusals that the same request will keep getting. */
const PERMANENT_ERROR_CODES = new Set([
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PRECONDITION_FAILED",
]);

function describeSaveError(error: unknown): ScoreSaveError {
  if (error instanceof TRPCClientError) {
    const code = (error.data as { code?: string } | null | undefined)?.code;
    if (code === "UNAUTHORIZED") {
      return { message: "Your session ended. Log in and retry.", retryable: false };
    }
    if (code) {
      return { message: error.message, retryable: !PERMANENT_ERROR_CODES.has(code) };
    }
  }
  return { message: "Couldn't reach the server.", retryable: true };
}

type ScoreQueueConfig<TData> = {
  kind: "regular" | "playoff";
  seasonId: string;
  eventId: string;
  eventQueryKey: QueryKey;
  saveScore: (
    cell: ScoreCell,
    points: number | null,
    signal: AbortSignal,
  ) => Promise<unknown>;
  patchEvent: (data: TData, cell: ScoreCell, points: number | null) => TData;
  /** Queries that derive from scores. Refreshed after a burst of saves, not per cell. */
  relatedQueryKeys: QueryKey[];
  /** Saving can change more than the score itself, e.g. fill a later playoff slot. */
  refetchEventAfterSaves: boolean;
};

/** Browser-only. Queues outlive the page so a save finishes after navigating away. */
const queues = new Map<string, ScoreQueue>();

function readLocalStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function useScoreQueue<TData>(config: ScoreQueueConfig<TData>) {
  const queryClient = useQueryClient();

  const [queue] = useState(() => {
    const isBrowser = typeof window !== "undefined";
    const storagePrefix = `vf-scorecard:${config.kind}:${config.seasonId}:${config.eventId}:`;
    const existing = isBrowser ? queues.get(storagePrefix) : undefined;
    if (existing) return existing;

    const created = new ScoreQueue({
      storagePrefix,
      storage: isBrowser ? readLocalStorage() : null,
      describeError: describeSaveError,
      save: async (cell, points, signal) => {
        await config.saveScore(cell, points, signal);
        // A refetch that started before this save would bring the old score back.
        await queryClient.cancelQueries({ queryKey: config.eventQueryKey });
        if (signal.aborted) return;
        queryClient.setQueryData<TData>(config.eventQueryKey, (data) =>
          data ? config.patchEvent(data, cell, points) : data,
        );
      },
      onSettled: ({ observed }) => {
        for (const queryKey of config.relatedQueryKeys) {
          void queryClient.invalidateQueries({
            queryKey,
            // The scorecard itself shows none of these scores. Marking them stale is
            // enough for the next page to refetch, and spares a season-wide reload here.
            refetchType: observed ? "none" : "active",
          });
        }
        if (config.refetchEventAfterSaves) {
          void queryClient.invalidateQueries({ queryKey: config.eventQueryKey });
        }
      },
    });

    if (isBrowser) {
      queues.set(storagePrefix, created);
      window.addEventListener("online", () => created.retryAll());
    }
    return created;
  });

  return queue;
}

/**
 * Score entry for one event: drafts, saving, retrying and keyboard order.
 * Mount it once per event (`key={eventId}`).
 */
export function useScoreEntry<TData>({
  matchups,
  isFetching,
  ...config
}: ScoreQueueConfig<TData> & {
  matchups: ScorecardMatchup[];
  isFetching: boolean;
}) {
  const queryClient = useQueryClient();
  const queue = useScoreQueue(config);
  const { drafts, entries } = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    () => EMPTY_SCORE_QUEUE_SNAPSHOT,
  );
  const order = scoreEntryOrder(matchups);

  // Compare leftovers from an earlier page load against up-to-date scores only.
  useEffect(() => {
    if (isFetching) return;
    const editableKeys = new Set(scoreEntryOrder(matchups));
    queue.restore((key) => {
      if (!editableKeys.has(key)) return undefined;
      const matchup = matchups.find((candidate) => key.startsWith(`${candidate.id}:`));
      return matchup?.scores.get(key) ?? null;
    });
  }, [queue, matchups, isFetching]);

  // Leaving the page or locking the phone never blurs the input being typed in.
  useEffect(() => {
    const commitAll = () => queue.commitAll();
    const commitWhenHidden = () => {
      if (document.visibilityState === "hidden") commitAll();
    };
    window.addEventListener("pagehide", commitAll);
    document.addEventListener("visibilitychange", commitWhenHidden);
    return () => {
      window.removeEventListener("pagehide", commitAll);
      document.removeEventListener("visibilitychange", commitWhenHidden);
      commitAll();
    };
  }, [queue]);

  return {
    entries: [...entries.values()],
    getCell: (cell: ScoreCell, savedPoints: number | null) => {
      const key = scoreCellKey(cell);
      const entry = entries.get(key);
      const points = entry ? entry.points : savedPoints;
      return {
        text: drafts.get(key) ?? (points === null ? "" : String(points)),
        status: entry?.status,
        error: entry?.error,
      };
    },
    type: (cell: ScoreCell, text: string, savedPoints: number | null) =>
      queue.setDraft(cell, text, savedPoints),
    commit: (key: string) => queue.commit(key),
    revert: (key: string) => queue.discardDraft(key),
    retry: (key: string) => queue.retry(key),
    retryAll: () => queue.retryAll(),
    discard: (key: string) => {
      queue.discard(key);
      // A save that timed out may still have gone through.
      void queryClient.invalidateQueries({ queryKey: config.eventQueryKey });
    },
    adjacentKey: (key: string, direction: 1 | -1) =>
      adjacentCellKey(order, key, direction),
  };
}

export type ScoreEntryControls = ReturnType<typeof useScoreEntry>;
