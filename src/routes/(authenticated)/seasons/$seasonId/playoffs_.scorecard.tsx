import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import z from "zod";
import { PlayoffEventMatchupsScoreTable } from "~/components/schedule/playoff-event-matchups-score-table";
import { Label } from "~/components/ui/label";
import { NativeSelect, NativeSelectOption } from "~/components/ui/native-select";
import { assertPermission } from "~/lib/permix/assert";
import { loadCachedFirst } from "~/lib/query/load-cached-first";
import { formatEventDateForDisplay } from "~/lib/schedule/slot-times";
import { useTRPC } from "~/trpc/react";

function formatEventDate(event: { date: string }) {
  return formatEventDateForDisplay(event.date).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function selectPlayoffEventId(events: { id: string }[], eventId: string | undefined) {
  return events.some((event) => event.id === eventId)
    ? eventId!
    : (events[0]?.id ?? null);
}

export const Route = createFileRoute(
  "/(authenticated)/seasons/$seasonId/playoffs_/scorecard",
)({
  component: PlayoffScorecardPage,
  beforeLoad: ({ context }) => {
    assertPermission(context.permix, "score.update");
  },
  validateSearch: z.object({
    eventId: z.string().optional(),
  }),
  loaderDeps: ({ search }) => ({ eventId: search.eventId }),
  loader: async ({ context, deps, params }) => {
    const events = await loadCachedFirst(
      context.queryClient,
      context.trpc.playoff.getScheduleEvents.queryOptions({
        seasonId: params.seasonId,
      }),
    );

    const selectedEventId = selectPlayoffEventId(events, deps.eventId);

    if (selectedEventId) {
      await loadCachedFirst(
        context.queryClient,
        context.trpc.playoff.getEventMatchupsForScoring.queryOptions({
          eventId: selectedEventId,
        }),
      );
    }
  },
});

function PlayoffScorecardPage() {
  const navigate = Route.useNavigate();
  const { eventId } = Route.useSearch();
  const { seasonId } = Route.useParams();
  const trpc = useTRPC();
  const { data: events } = useSuspenseQuery(
    trpc.playoff.getScheduleEvents.queryOptions({ seasonId }),
  );
  const selectedEventId = selectPlayoffEventId(events, eventId);
  const manualEventId = events.some((event) => event.id === eventId)
    ? eventId
    : undefined;

  if (!events.length) {
    return (
      <div className="container mx-auto px-4 py-8">
        <p className="text-muted-foreground">
          No playoff events have been scheduled yet.
        </p>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mx-auto mb-6 max-w-xl space-y-2">
        <Label htmlFor="playoff-scorecard-event">Playoff event</Label>
        <NativeSelect
          id="playoff-scorecard-event"
          className="h-11"
          value={manualEventId ?? selectedEventId ?? ""}
          onChange={(event) => {
            navigate({
              search: (prev) => ({
                ...prev,
                eventId: event.target.value || undefined,
              }),
              replace: true,
              resetScroll: false,
            });
          }}
        >
          {events.map((event) => (
            <NativeSelectOption key={event.id} value={event.id}>
              {formatEventDate(event)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      {selectedEventId ? (
        <PlayoffEventMatchupsScoreTable eventId={selectedEventId} />
      ) : (
        <p className="text-muted-foreground mx-auto max-w-xl">
          Select a playoff event to enter scores.
        </p>
      )}
    </div>
  );
}
