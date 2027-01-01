import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CalendarPlus, FileText, Loader2, Sparkles } from "lucide-react";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import {
  ScheduleBuilder,
  type ScheduleBuilderToolbarControls,
} from "~/components/schedule-builder/schedule-builder";
import { Button } from "~/components/ui/button";
import { assertPermission } from "~/lib/permix/assert";
import { mapPlayoffSnapshotToSaveInput } from "~/lib/schedule/playoff-builder-state";
import { useTRPC } from "~/trpc/react";
import type { ScheduleBuilderSnapshot } from "~/validators/schedule-builder.validators";

type ReplaceSchedule = ScheduleBuilderToolbarControls["replaceSchedule"];

export const Route = createFileRoute(
  "/(authenticated)/seasons/$seasonId/playoffs_/build",
)({
  component: PlayoffBuildPage,
  beforeLoad: ({ context }) => {
    assertPermission(context.permix, "playoff.build");
  },
  // The builder reads its state once, on entry, so entry has to wait for current data:
  // never a hover preload or a cached match from before the last edit.
  preload: false,
  preloadStaleTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ params, context }) => {
      const { seasonId } = params;
      await context.queryClient.query(
        context.trpc.playoff.getScheduleBuilderState.queryOptions(
          { seasonId },
          { staleTime: 0 },
        ),
      );
    },
  },
});

function PlayoffBuildPage() {
  const { seasonId } = Route.useParams();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const { data } = useSuspenseQuery(
    trpc.playoff.getScheduleBuilderState.queryOptions(
      { seasonId },
      {
        staleTime: 0,
        // The loader already fetched this. Edits live in the builder from here on.
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
    ),
  );
  const { mutateAsync: saveScheduleAsync } = useMutation(
    trpc.playoff.saveSchedule.mutationOptions({
      // Fail right away when offline, so the builder shows it instead of "Saving…".
      networkMode: "always",
    }),
  );
  const { mutateAsync: createDatesAsync } = useMutation(
    trpc.playoff.createDefaultScheduleEvents.mutationOptions(),
  );
  const { mutateAsync: regenerateScheduleAsync } = useMutation(
    trpc.playoff.regenerateSchedule.mutationOptions(),
  );
  /** Which toolbar action is running, to show its progress on the right button. */
  const [running, setRunning] = useState<"dates" | "generate" | null>(null);

  const handleSave = useCallback(
    async (snapshot: ScheduleBuilderSnapshot) => {
      await saveScheduleAsync(mapPlayoffSnapshotToSaveInput(seasonId, snapshot));
    },
    [saveScheduleAsync, seasonId],
  );

  const loadBuilderState = () =>
    queryClient.query(
      trpc.playoff.getScheduleBuilderState.queryOptions({ seasonId }, { staleTime: 0 }),
    );

  const handleCreateDates = async (replaceSchedule: ReplaceSchedule) => {
    setRunning("dates");
    try {
      let eventsCreated = 0;
      await replaceSchedule({
        mutate: async () => {
          ({ eventsCreated } = await createDatesAsync({ seasonId }));
        },
        load: loadBuilderState,
      });
      toast.success(`Created ${eventsCreated} playoff dates.`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to create playoff dates",
      );
    }
    setRunning(null);
  };

  const handleRegenerate = async (replaceSchedule: ReplaceSchedule) => {
    setRunning("generate");
    try {
      let scheduledCount = 0;
      let unscheduledCount = 0;
      await replaceSchedule({
        mutate: async () => {
          ({ scheduledCount, unscheduledCount } = await regenerateScheduleAsync({
            seasonId,
          }));
        },
        load: loadBuilderState,
      });

      toast.success(
        unscheduledCount > 0
          ? `Generated playoff schedule: ${scheduledCount} placed, ${unscheduledCount} unscheduled.`
          : `Generated playoff schedule: ${scheduledCount} matchups placed.`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to generate playoff schedule",
      );
    }
    setRunning(null);
  };

  if (!data.hasMatchups) {
    return (
      <div className="flex h-[calc(100vh-4rem)] items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold">No playoff matchups</h2>
          <p className="text-muted-foreground mt-2">
            Generate playoff brackets before building the playoff schedule.
          </p>
        </div>
      </div>
    );
  }

  return (
    <ScheduleBuilder
      key={seasonId}
      initialState={data}
      title="Build Playoff Schedule"
      onSave={handleSave}
      renderToolbarActions={({ hasEvents, isBusy, replaceSchedule }) => (
        <>
          <Button asChild={hasEvents} variant="outline" size="sm" disabled={!hasEvents}>
            {hasEvents ? (
              <a
                href={`/api/playoff-event-pdf?seasonId=${encodeURIComponent(seasonId)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <FileText className="mr-2 size-4" />
                Playoff PDF
              </a>
            ) : (
              <>
                <FileText className="mr-2 size-4" />
                Playoff PDF
              </>
            )}
          </Button>
          {!hasEvents ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleCreateDates(replaceSchedule)}
              disabled={isBusy}
            >
              {running === "dates" ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  <CalendarPlus className="mr-2 size-4" />
                  Create Playoff Dates
                </>
              )}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRegenerate(replaceSchedule)}
            disabled={isBusy || !hasEvents}
          >
            {running === "generate" ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                Generating...
              </>
            ) : (
              <>
                <Sparkles className="mr-2 size-4" />
                Generate
              </>
            )}
          </Button>
        </>
      )}
    />
  );
}
