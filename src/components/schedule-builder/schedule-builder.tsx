import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useBlocker } from "@tanstack/react-router";
import { format } from "date-fns";
import {
  AlertCircle,
  CalendarPlus,
  Check,
  Cloud,
  Loader2,
  RotateCw,
  Undo2,
} from "lucide-react";
import {
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { Button } from "~/components/ui/button";
import { Calendar } from "~/components/ui/calendar";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
import { combineDateAndTime, getTimePart } from "~/lib/schedule/slot-times";
import { cn } from "~/lib/utils";
import type {
  ScheduleBuilderInitialState,
  ScheduleBuilderSnapshot,
} from "~/validators/schedule-builder.validators";
import {
  createScheduleAutosave,
  replaceScheduleFromServer,
  type ScheduleAutosave,
} from "./autosave";
import { EventCard } from "./event-card";
import { MatchupBlockOverlay } from "./matchup-block";
import { ScheduleBuilderMobileNotice } from "./schedule-builder-mobile-notice";
import {
  createScheduleStore,
  getSaveStatus,
  hasUnsavedChanges,
  ScheduleStoreContext,
  useScheduleStore,
} from "./store";
import type { DragData, DropData } from "./types";
import { UnscheduledPanel } from "./unscheduled-panel";

const SCORED_MATCHUP_LOCKED_MESSAGE =
  "Games with scores are locked. Other games can't be placed above them.";

const SAVE_ERROR_TOAST_ID = "schedule-save-error";

export type ScheduleBuilderToolbarControls = {
  hasEvents: boolean;
  /** A save or a server-side rewrite is running, or the board needs a reload. */
  isBusy: boolean;
  /**
   * Run a server operation that rewrites the schedule, then show the result from
   * `load`. Pending edits are saved first. Rejects when any step fails.
   */
  replaceSchedule: (operation: {
    mutate: () => Promise<void>;
    load: () => Promise<ScheduleBuilderInitialState>;
  }) => Promise<void>;
};

export type ScheduleBuilderProps = {
  /**
   * Read once, on mount. Later values are ignored so a refetch can never replace
   * unsaved edits. Give each season its own `key`.
   */
  initialState: ScheduleBuilderInitialState;
  /** Read once, on mount, so a board always saves to the season it was loaded from. */
  onSave: (snapshot: ScheduleBuilderSnapshot) => Promise<void>;
  renderToolbarActions?: (controls: ScheduleBuilderToolbarControls) => ReactNode;
  title?: ReactNode;
};

export function ScheduleBuilder({
  initialState,
  onSave,
  renderToolbarActions,
  title = "Build Schedule",
}: ScheduleBuilderProps) {
  const [store] = useState(() => createScheduleStore(initialState));
  const [autosave] = useState(() =>
    createScheduleAutosave({
      store,
      save: onSave,
      onError: (message) => toast.error(message, { id: SAVE_ERROR_TOAST_ID }),
    }),
  );

  useEffect(() => {
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") void autosave.flush();
    };

    autosave.start();
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", saveWhenHidden);
      autosave.stop();
    };
  }, [autosave]);

  // Finish saving before leaving, so the next page (or coming straight back here)
  // reads the saved schedule.
  const confirmLeave = useCallback(async () => {
    if (!hasUnsavedChanges(store.getState())) return false;
    await autosave.flush();
    if (!hasUnsavedChanges(store.getState())) return false;
    return !window.confirm(
      "Your latest schedule changes couldn't be saved. Leave without saving them?",
    );
  }, [autosave, store]);
  const shouldWarnBeforeUnload = useCallback(
    () => hasUnsavedChanges(store.getState()),
    [store],
  );
  useBlocker({
    shouldBlockFn: confirmLeave,
    // A save in flight still counts as unsaved until the server confirms it.
    enableBeforeUnload: shouldWarnBeforeUnload,
  });

  return (
    <ScheduleStoreContext value={store}>
      <ScheduleBoard
        autosave={autosave}
        renderToolbarActions={renderToolbarActions}
        title={title}
      />
    </ScheduleStoreContext>
  );
}

type ScheduleBoardProps = Pick<ScheduleBuilderProps, "renderToolbarActions" | "title"> & {
  autosave: ScheduleAutosave;
};

function ScheduleBoard({ autosave, renderToolbarActions, title }: ScheduleBoardProps) {
  const dndId = useId();
  const store = use(ScheduleStoreContext);
  const addEvents = useScheduleStore((state) => state.addEvents);
  const setActiveMatchup = useScheduleStore((state) => state.setActiveMatchup);
  const moveScheduledToUnscheduled = useScheduleStore(
    (state) => state.moveScheduledToUnscheduled,
  );
  const moveMatchupToCourt = useScheduleStore((state) => state.moveMatchupToCourt);
  const reorderMatchup = useScheduleStore((state) => state.reorderMatchup);
  const undo = useScheduleStore((state) => state.undo);

  const eventIds = useScheduleStore(useShallow((state) => state.events.map((e) => e.id)));
  const activeMatchup = useScheduleStore((state) => state.activeMatchup);
  const canUndo = useScheduleStore((state) => state.undoStack.length > 0);
  const isSaving = useScheduleStore((state) => state.isSaving);
  const isLocked = useScheduleStore((state) => state.lock !== null);

  // Skipped while typing in a field, where the browser's own undo applies.
  useHotkeys("mod+z", undo, { preventDefault: true }, [undo]);

  const replaceSchedule: ScheduleBuilderToolbarControls["replaceSchedule"] = useCallback(
    async (operation) => {
      if (!store) return;
      await replaceScheduleFromServer({ store, autosave, ...operation });
    },
    [autosave, store],
  );

  const mouseSensor = useSensor(MouseSensor, {
    activationConstraint: { distance: 5 },
  });
  const touchSensor = useSensor(TouchSensor, {
    activationConstraint: { delay: 150, tolerance: 5 },
  });
  const sensors = useSensors(mouseSensor, touchSensor);

  const handleAddEvents = useCallback(
    (dates: Date[], startTime: string) => {
      const events = dates
        .map((date) => ({
          name: format(date, "MMM d, yyyy"),
          date: combineDateAndTime(format(date, "yyyy-MM-dd"), startTime),
        }))
        .sort((a, b) => a.date.localeCompare(b.date));

      addEvents(events);
    },
    [addEvents],
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const dragData = event.active.data.current as DragData;
      if (dragData?.type === "matchup") {
        setActiveMatchup(dragData.matchup);
      }
    },
    [setActiveMatchup],
  );

  const handleDragCancel = useCallback(() => setActiveMatchup(null), [setActiveMatchup]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveMatchup(null);

      const { active, over } = event;
      const notifyIfBlocked = (applied: boolean) => {
        if (!applied) toast.error(SCORED_MATCHUP_LOCKED_MESSAGE);
      };
      if (!over) return;

      const dragData = active.data.current as DragData;
      if (!dragData || dragData.type !== "matchup") return;

      const matchup = dragData.matchup;
      const source = dragData.source;
      const overData = over.data.current as
        | DropData
        | { type: "unscheduled" }
        | DragData
        | undefined;

      if (overData?.type === "unscheduled") {
        if (source.type === "scheduled") {
          notifyIfBlocked(
            moveScheduledToUnscheduled(
              matchup,
              source.eventId,
              source.courtId,
              source.index,
            ),
          );
        }
        return;
      }

      if (overData?.type === "court") {
        const { eventId, courtId } = overData as DropData;
        notifyIfBlocked(moveMatchupToCourt(matchup, source, eventId, courtId));
        return;
      }

      if (overData?.type === "matchup") {
        const overDragData = overData as DragData;
        const overSource = overDragData.source;

        if (source.type === "scheduled" && overSource.type === "scheduled") {
          if (
            source.eventId === overSource.eventId &&
            source.courtId === overSource.courtId
          ) {
            notifyIfBlocked(
              reorderMatchup(
                source.eventId,
                source.courtId,
                matchup.id,
                overDragData.matchup.id,
              ),
            );
            return;
          }

          notifyIfBlocked(
            moveMatchupToCourt(
              matchup,
              source,
              overSource.eventId,
              overSource.courtId,
              overSource.index,
            ),
          );
          return;
        }

        if (source.type === "unscheduled" && overSource.type === "scheduled") {
          notifyIfBlocked(
            moveMatchupToCourt(
              matchup,
              source,
              overSource.eventId,
              overSource.courtId,
              overSource.index,
            ),
          );
        }
      }
    },
    [setActiveMatchup, moveScheduledToUnscheduled, moveMatchupToCourt, reorderMatchup],
  );

  return (
    <>
      <ScheduleBuilderMobileNotice title={title} />

      <div className="hidden min-h-0 md:flex md:flex-1 md:flex-col">
        <ReloadRequiredBanner />
        <DndContext
          id={dndId}
          sensors={sensors}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <div
            className={cn("flex min-h-0 flex-1", isLocked && "opacity-60")}
            inert={isLocked}
          >
            <UnscheduledPanel />

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="bg-card flex items-center justify-between border-b p-4">
                <h2 className="text-xl font-semibold tracking-tight">{title}</h2>

                <div className="flex items-center gap-3">
                  <SaveStatusIndicator onRetry={autosave.flush} />

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={undo}
                    disabled={!canUndo}
                    title="Undo (Ctrl+Z or ⌘Z)"
                  >
                    <Undo2 className="mr-2 size-4" />
                    Undo
                  </Button>

                  {renderToolbarActions?.({
                    hasEvents: eventIds.length > 0,
                    isBusy: isSaving || isLocked,
                    replaceSchedule,
                  })}

                  <AddEventsPopover onAddEvents={handleAddEvents} />
                </div>
              </div>

              <div className="flex-1 overflow-x-auto overflow-y-auto p-6">
                {eventIds.length === 0 ? (
                  <div className="text-muted-foreground flex h-full flex-col items-center justify-center">
                    <CalendarPlus className="mb-4 size-16 opacity-30" />
                    <p className="text-lg font-medium">No events yet</p>
                    <p className="mt-1 text-sm">
                      Create an event to start scheduling matchups
                    </p>
                    <AddEventsPopover
                      onAddEvents={handleAddEvents}
                      triggerClassName="mt-4"
                    >
                      Create First Event
                    </AddEventsPopover>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-6 pb-4">
                    {eventIds.map((eventId) => (
                      <EventCard key={eventId} eventId={eventId} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <DragOverlay dropAnimation={null}>
            {activeMatchup ? <MatchupBlockOverlay matchup={activeMatchup} /> : null}
          </DragOverlay>
        </DndContext>
      </div>
    </>
  );
}

function SaveStatusIndicator({ onRetry }: { onRetry: () => Promise<void> }) {
  const status = useScheduleStore(getSaveStatus);
  const saveError = useScheduleStore((state) => state.saveError);

  return (
    <div className="text-muted-foreground flex items-center gap-2 text-sm">
      <div role="status" className="flex items-center gap-2">
        {status === "saving" ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            <span>Saving…</span>
          </>
        ) : status === "error" ? (
          <>
            <AlertCircle className="text-destructive size-4" />
            <span className="text-destructive" title={saveError ?? undefined}>
              Save failed
            </span>
          </>
        ) : status === "unsaved" ? (
          <>
            <Cloud className="size-4" />
            <span>Unsaved changes</span>
          </>
        ) : (
          <>
            <Check className="size-4 text-green-500" />
            <span>Saved</span>
          </>
        )}
      </div>
      {status === "error" ? (
        <Button variant="outline" size="sm" onClick={() => void onRetry()}>
          <RotateCw className="mr-2 size-4" />
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/** Shown when the server rewrote the schedule but the result couldn't be read back. */
function ReloadRequiredBanner() {
  const isReloadRequired = useScheduleStore((state) => state.lock === "reload-required");
  if (!isReloadRequired) return null;

  return (
    <div
      role="alert"
      className="border-destructive/40 bg-destructive/10 flex items-center justify-between gap-4 border-b px-4 py-3 text-sm"
    >
      <p>
        The schedule was updated, but the new version couldn&apos;t be loaded. Editing is
        off until you reload.
      </p>
      <Button size="sm" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}

type AddEventsPopoverProps = {
  onAddEvents: (dates: Date[], startTime: string) => void;
  children?: ReactNode;
  triggerClassName?: string;
};

function AddEventsPopover({
  onAddEvents,
  children = "Add Event",
  triggerClassName,
}: AddEventsPopoverProps) {
  const [open, setOpen] = useState(false);
  const [selectedDates, setSelectedDates] = useState<Date[] | undefined>();
  const [startTime, setStartTime] = useState(() => getTimePart(""));

  const selectedCount = selectedDates?.length ?? 0;
  const sortedDates = useMemo(
    () => [...(selectedDates ?? [])].sort((a, b) => a.getTime() - b.getTime()),
    [selectedDates],
  );

  const handleCreate = useCallback(() => {
    if (sortedDates.length === 0) return;
    onAddEvents(sortedDates, startTime);
    setSelectedDates(undefined);
    setOpen(false);
  }, [onAddEvents, sortedDates, startTime]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button className={triggerClassName}>
          <CalendarPlus className="mr-2 size-4" />
          {children}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto p-0">
        <div className="border-b px-4 py-3">
          <PopoverHeader>
            <PopoverTitle>Create events</PopoverTitle>
            <PopoverDescription>
              Select one or more dates and a start time.
            </PopoverDescription>
          </PopoverHeader>
        </div>
        <Calendar
          mode="multiple"
          selected={selectedDates}
          onSelect={setSelectedDates}
          autoFocus
        />
        <div className="border-t px-3 py-3">
          <Label htmlFor="event-start-time" className="text-xs">
            Start time
          </Label>
          <Input
            id="event-start-time"
            type="time"
            value={startTime}
            onChange={(event) => setStartTime(event.target.value)}
            className="mt-1 h-9"
          />
        </div>
        <div className="flex items-center justify-between gap-3 border-t p-3">
          <span className="text-muted-foreground text-sm">
            {selectedCount === 0
              ? "No dates selected"
              : `${selectedCount} date${selectedCount === 1 ? "" : "s"} selected`}
          </span>
          <Button size="sm" onClick={handleCreate} disabled={selectedCount === 0}>
            Create
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
