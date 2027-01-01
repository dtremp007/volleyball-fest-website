import { arrayMove } from "@dnd-kit/sortable";
import { createContext, use } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { DragData, Matchup, ScheduleEvent } from "./types";
import {
  countScoredMatchups,
  createNewEvent,
  movesScoredMatchup,
  sortEventsByDate,
} from "./utils";

export const UNDO_LIMIT = 50;

/** The part of the state that edits change, autosave persists and undo restores. */
type ScheduleBoard = {
  events: ScheduleEvent[];
  unscheduledMatchups: Matchup[];
};

export type ScheduleStoreInitialState = ScheduleBoard & {
  matchupsByCategory: Record<string, Matchup[]>;
};

/**
 * `replacing`: the server is rewriting the schedule, so edits would be lost.
 * `reload-required`: it was rewritten but couldn't be read back, so saving this
 * board would overwrite the new schedule.
 */
export type ScheduleLock = "replacing" | "reload-required";

type ScheduleState = ScheduleStoreInitialState & {
  activeMatchup: Matchup | null;
  /** Goes up by one with every edit, including undo. Never goes down. */
  editVersion: number;
  /** The newest `editVersion` the server has confirmed. */
  savedVersion: number;
  isSaving: boolean;
  /** Message from the last save, until the next attempt starts. */
  saveError: string | null;
  undoStack: ScheduleBoard[];
  /** Consecutive edits with the same key share one undo step. */
  lastEditKey: string | null;
  lock: ScheduleLock | null;
};

type ScheduleActions = {
  /** Replace everything with server state. Drops undo history. */
  init: (initial: ScheduleStoreInitialState) => void;
  setActiveMatchup: (matchup: Matchup | null) => void;
  moveScheduledToUnscheduled: (
    matchup: Matchup,
    sourceEventId: string,
    sourceCourtId: string,
    sourceIndex: number,
  ) => boolean;
  moveMatchupToCourt: (
    matchup: Matchup,
    source: DragData["source"],
    targetEventId: string,
    targetCourtId: string,
    targetIndex?: number,
  ) => boolean;
  reorderMatchup: (
    eventId: string,
    courtId: "A" | "B",
    activeMatchupId: string,
    overMatchupId: string,
  ) => boolean;
  addEvent: (name: string, date: string) => void;
  addEvents: (events: { name: string; date: string }[]) => void;
  deleteEvent: (eventId: string) => boolean;
  updateEvent: (
    eventId: string,
    updates: Partial<Pick<ScheduleEvent, "name" | "date" | "startTime">>,
  ) => void;
  undo: () => void;
  saveStarted: () => void;
  saveSucceeded: (version: number) => void;
  saveFailed: (message: string) => void;
  setLock: (lock: ScheduleLock | null) => void;
};

export type ScheduleStoreState = ScheduleState & ScheduleActions;
export type ScheduleStore = StoreApi<ScheduleStoreState>;

export function hasUnsavedChanges(
  state: Pick<ScheduleState, "editVersion" | "savedVersion">,
) {
  return state.editVersion > state.savedVersion;
}

export type SaveStatus = "saved" | "unsaved" | "saving" | "error";

export function getSaveStatus(
  state: Pick<ScheduleState, "editVersion" | "savedVersion" | "isSaving" | "saveError">,
): SaveStatus {
  if (state.isSaving) return "saving";
  if (!hasUnsavedChanges(state)) return "saved";
  return state.saveError === null ? "unsaved" : "error";
}

/** Move actions return false when they were refused because a played game would move. */
export function createScheduleStore(initial: ScheduleStoreInitialState): ScheduleStore {
  return createStore<ScheduleStoreState>((set) => {
    /** Every board change goes through here. Return null when nothing changes. */
    const edit = (
      update: (state: ScheduleState) => Partial<ScheduleBoard> | null,
      editKey: string | null = null,
    ) => {
      set((state) => {
        if (state.lock) return state;
        const next = update(state);
        if (!next) return state;

        const continuesLastEdit = editKey !== null && editKey === state.lastEditKey;
        return {
          ...next,
          editVersion: state.editVersion + 1,
          lastEditKey: editKey,
          undoStack: continuesLastEdit
            ? state.undoStack
            : [
                ...state.undoStack.slice(-(UNDO_LIMIT - 1)),
                { events: state.events, unscheduledMatchups: state.unscheduledMatchups },
              ],
        };
      });
    };

    return {
      events: sortEventsByDate(initial.events),
      unscheduledMatchups: initial.unscheduledMatchups,
      matchupsByCategory: initial.matchupsByCategory,
      activeMatchup: null,
      editVersion: 0,
      savedVersion: 0,
      isSaving: false,
      saveError: null,
      undoStack: [],
      lastEditKey: null,
      lock: null,

      init: (next) => {
        set((state) => ({
          events: sortEventsByDate(next.events),
          unscheduledMatchups: next.unscheduledMatchups,
          matchupsByCategory: next.matchupsByCategory,
          activeMatchup: null,
          // Versions stay monotonic so a late save result can't match a new edit.
          savedVersion: state.editVersion,
          saveError: null,
          undoStack: [],
          lastEditKey: null,
        }));
      },

      setActiveMatchup: (matchup) => {
        set({ activeMatchup: matchup });
      },

      moveScheduledToUnscheduled: (
        matchup,
        sourceEventId,
        sourceCourtId,
        sourceIndex,
      ) => {
        let blocked = false;
        edit((state) => {
          const eventIndex = state.events.findIndex((evt) => evt.id === sourceEventId);
          const currentEvent = eventIndex >= 0 ? state.events[eventIndex] : null;
          if (!currentEvent) return null;

          const courtIndex = currentEvent.courts.findIndex(
            (court) => court.id === sourceCourtId,
          );
          const currentCourt = courtIndex >= 0 ? currentEvent.courts[courtIndex] : null;
          if (!currentCourt) return null;

          if (
            sourceIndex < 0 ||
            sourceIndex >= currentCourt.matchups.length ||
            currentCourt.matchups[sourceIndex]?.id !== matchup.id
          ) {
            return null;
          }

          const nextMatchups = [...currentCourt.matchups];
          nextMatchups.splice(sourceIndex, 1);

          const nextCourts = [...currentEvent.courts] as [
            ScheduleEvent["courts"][0],
            ScheduleEvent["courts"][1],
          ];
          nextCourts[courtIndex] = { ...currentCourt, matchups: nextMatchups };

          const nextEvents = [...state.events];
          nextEvents[eventIndex] = { ...currentEvent, courts: nextCourts };
          if (movesScoredMatchup(state.events, nextEvents)) {
            blocked = true;
            return null;
          }

          const alreadyUnscheduled = state.unscheduledMatchups.some(
            (m) => m.id === matchup.id,
          );

          return {
            events: nextEvents,
            unscheduledMatchups: alreadyUnscheduled
              ? state.unscheduledMatchups
              : [...state.unscheduledMatchups, matchup],
          };
        });
        return !blocked;
      },

      moveMatchupToCourt: (
        matchup,
        source,
        targetEventId,
        targetCourtId,
        targetIndex,
      ) => {
        let blocked = false;
        edit((state) => {
          const targetEventIdx = state.events.findIndex((e) => e.id === targetEventId);
          if (targetEventIdx < 0) return null;

          // A drop can outlive the state it started from. Refuse to place a game that is
          // no longer where the drag picked it up, or it would end up scheduled twice.
          const sourceMatchups =
            source.type === "scheduled"
              ? state.events
                  .find((e) => e.id === source.eventId)
                  ?.courts.find((c) => c.id === source.courtId)?.matchups
              : state.unscheduledMatchups;
          if (!sourceMatchups?.some((m) => m.id === matchup.id)) return null;

          // Dropping the last game back on its own court changes nothing.
          if (
            source.type === "scheduled" &&
            source.eventId === targetEventId &&
            source.courtId === targetCourtId &&
            targetIndex === undefined &&
            sourceMatchups.at(-1)?.id === matchup.id
          ) {
            return null;
          }

          const nextEvents = [...state.events];

          // Remove from source if scheduled
          if (source.type === "scheduled") {
            const sourceEventIdx = nextEvents.findIndex((e) => e.id === source.eventId);
            if (sourceEventIdx >= 0) {
              const sourceEvent = nextEvents[sourceEventIdx];
              const sourceCourtIdx = sourceEvent.courts.findIndex(
                (c) => c.id === source.courtId,
              );
              if (sourceCourtIdx >= 0) {
                const sourceCourt = sourceEvent.courts[sourceCourtIdx];
                const nextSourceMatchups = sourceCourt.matchups.filter(
                  (m) => m.id !== matchup.id,
                );
                const nextSourceCourts = [...sourceEvent.courts] as [
                  ScheduleEvent["courts"][0],
                  ScheduleEvent["courts"][1],
                ];
                nextSourceCourts[sourceCourtIdx] = {
                  ...sourceCourt,
                  matchups: nextSourceMatchups,
                };
                nextEvents[sourceEventIdx] = { ...sourceEvent, courts: nextSourceCourts };
              }
            }
          }

          // Insert into target court
          const targetEvent = nextEvents[targetEventIdx];
          const targetCourtIdx = targetEvent.courts.findIndex(
            (c) => c.id === targetCourtId,
          );
          if (targetCourtIdx < 0) return null;

          const targetCourt = targetEvent.courts[targetCourtIdx];
          const nextTargetMatchups = [...targetCourt.matchups];

          if (targetIndex !== undefined && targetIndex >= 0) {
            nextTargetMatchups.splice(targetIndex, 0, matchup);
          } else {
            nextTargetMatchups.push(matchup);
          }

          const nextTargetCourts = [...targetEvent.courts] as [
            ScheduleEvent["courts"][0],
            ScheduleEvent["courts"][1],
          ];
          nextTargetCourts[targetCourtIdx] = {
            ...targetCourt,
            matchups: nextTargetMatchups,
          };
          nextEvents[targetEventIdx] = { ...targetEvent, courts: nextTargetCourts };
          if (movesScoredMatchup(state.events, nextEvents)) {
            blocked = true;
            return null;
          }

          let nextUnscheduled = state.unscheduledMatchups;
          if (source.type === "unscheduled") {
            nextUnscheduled = nextUnscheduled.filter((m) => m.id !== matchup.id);
          }

          return {
            events: nextEvents,
            unscheduledMatchups: nextUnscheduled,
          };
        });
        return !blocked;
      },

      reorderMatchup: (eventId, courtId, activeMatchupId, overMatchupId) => {
        let blocked = false;
        edit((state) => {
          const eventIdx = state.events.findIndex((e) => e.id === eventId);
          if (eventIdx < 0) return null;

          const event = state.events[eventIdx];
          const courtIdx = event.courts.findIndex((c) => c.id === courtId);
          if (courtIdx < 0) return null;

          const court = event.courts[courtIdx];
          const oldIndex = court.matchups.findIndex((m) => m.id === activeMatchupId);
          const newIndex = court.matchups.findIndex((m) => m.id === overMatchupId);
          if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return null;

          const nextMatchups = arrayMove(court.matchups, oldIndex, newIndex);
          const nextCourts = [...event.courts] as [
            ScheduleEvent["courts"][0],
            ScheduleEvent["courts"][1],
          ];
          nextCourts[courtIdx] = { ...court, matchups: nextMatchups };

          const nextEvents = [...state.events];
          nextEvents[eventIdx] = { ...event, courts: nextCourts };
          if (movesScoredMatchup(state.events, nextEvents)) {
            blocked = true;
            return null;
          }

          return { events: nextEvents };
        });
        return !blocked;
      },

      addEvent: (name, date) => {
        edit((state) => ({
          events: sortEventsByDate([...state.events, createNewEvent(name, date)]),
        }));
      },

      addEvents: (events) => {
        if (events.length === 0) return;

        edit((state) => ({
          events: sortEventsByDate([
            ...state.events,
            ...events.map((event) => createNewEvent(event.name, event.date)),
          ]),
        }));
      },

      deleteEvent: (eventId) => {
        let blocked = false;
        edit((state) => {
          const event = state.events.find((e) => e.id === eventId);
          if (!event) return null;
          if (countScoredMatchups(event) > 0) {
            blocked = true;
            return null;
          }

          const matchupsToReturn: Matchup[] = [];
          event.courts.forEach((court) => {
            court.matchups.forEach((matchup) => {
              matchupsToReturn.push(matchup);
            });
          });

          return {
            events: state.events.filter((e) => e.id !== eventId),
            unscheduledMatchups:
              matchupsToReturn.length > 0
                ? [...state.unscheduledMatchups, ...matchupsToReturn]
                : state.unscheduledMatchups,
          };
        });
        return !blocked;
      },

      updateEvent: (eventId, updates) => {
        // Keystrokes in one field undo together instead of one letter at a time.
        const editKey = `${eventId}:${Object.keys(updates).sort().join(",")}`;
        edit((state) => {
          const current = state.events.find((event) => event.id === eventId);
          const fields = Object.keys(updates) as (keyof typeof updates)[];
          if (!current || fields.every((field) => current[field] === updates[field])) {
            return null;
          }

          const nextEvents = state.events.map((event) =>
            event.id === eventId ? { ...event, ...updates } : event,
          );
          return {
            // Re-sort only when the date changes so cards don't jump while renaming.
            events:
              updates.date !== undefined ? sortEventsByDate(nextEvents) : nextEvents,
          };
        }, editKey);
      },

      undo: () => {
        set((state) => {
          const previous = state.undoStack.at(-1);
          // Undoing under an active drag would leave the drop pointing at a stale source.
          if (!previous || state.lock || state.activeMatchup) return state;

          return {
            ...previous,
            undoStack: state.undoStack.slice(0, -1),
            lastEditKey: null,
            // Undo is an edit like any other: it still has to reach the server.
            editVersion: state.editVersion + 1,
          };
        });
      },

      saveStarted: () => {
        set({ isSaving: true, saveError: null });
      },

      saveSucceeded: (version) => {
        set((state) => ({
          isSaving: false,
          savedVersion: Math.max(state.savedVersion, version),
        }));
      },

      saveFailed: (message) => {
        set({ isSaving: false, saveError: message });
      },

      setLock: (lock) => {
        set({ lock });
      },
    };
  });
}

/** One store per mounted builder, so seasons and playoffs never share state. */
export const ScheduleStoreContext = createContext<ScheduleStore | null>(null);

export function useScheduleStore<T>(selector: (state: ScheduleStoreState) => T): T {
  const store = use(ScheduleStoreContext);
  if (!store) throw new Error("useScheduleStore must be used inside ScheduleBuilder");
  return useStore(store, selector);
}
