import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { addDays, isWithinInterval, startOfDay, subDays } from "date-fns";
import z from "zod";

import { EventMatchupsScoreTable } from "~/components/schedule/event-matchups-score-table";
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

/** Defaults to the event closest to today unless the URL names a known one. */
function selectScorecardEvent(
  schedule: { id: string; date: string }[],
  eventId: string | undefined,
) {
  const today = startOfDay(new Date());
  const range = { start: subDays(today, 2), end: addDays(today, 2) };
  const eventWithin2Days = schedule.find((e) => {
    const eventDate = startOfDay(formatEventDateForDisplay(e.date));
    return isWithinInterval(eventDate, range);
  });

  const defaultEventId = eventWithin2Days?.id ?? null;
  const selectedEventId = schedule.some((event) => event.id === eventId)
    ? eventId!
    : defaultEventId;

  return { defaultEventId, selectedEventId };
}

export const Route = createFileRoute("/(authenticated)/seasons/$seasonId/scorecard")({
  component: ScorecardPage,
  beforeLoad: ({ context }) => {
    assertPermission(context.permix, "score.update");
  },
  validateSearch: z.object({
    eventId: z.string().optional(),
  }),
  loaderDeps: ({ search }) => ({ eventId: search.eventId }),
  loader: async ({ context, deps, params }) => {
    const schedule = await loadCachedFirst(
      context.queryClient,
      context.trpc.matchup.getPublicSchedule.queryOptions({
        seasonId: params.seasonId,
        upcomingOnly: false,
      }),
    );

    const { selectedEventId } = selectScorecardEvent(schedule, deps.eventId);

    if (selectedEventId) {
      await loadCachedFirst(
        context.queryClient,
        context.trpc.matchup.getEventMatchupsForScoring.queryOptions({
          eventId: selectedEventId,
        }),
      );
    }
  },
});

function ScorecardPage() {
  const navigate = Route.useNavigate();
  const { eventId } = Route.useSearch();
  const { seasonId } = Route.useParams();
  const trpc = useTRPC();
  const { data: schedule } = useSuspenseQuery(
    trpc.matchup.getPublicSchedule.queryOptions({ seasonId, upcomingOnly: false }),
  );
  const { defaultEventId, selectedEventId } = selectScorecardEvent(schedule, eventId);

  const defaultEvent = schedule.find(
    (scheduledEvent) => scheduledEvent.id === defaultEventId,
  );
  const manualEventId = schedule.some((scheduledEvent) => scheduledEvent.id === eventId)
    ? eventId
    : undefined;

  if (!schedule.length) {
    return (
      <div className="container mx-auto px-4 py-8">
        <p className="text-muted-foreground">
          No hay partidos programados para anotar en los próximos días.
        </p>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mx-auto mb-6 max-w-xl space-y-2">
        <Label htmlFor="scorecard-event">Event</Label>
        <NativeSelect
          id="scorecard-event"
          value={manualEventId ?? defaultEventId ?? ""}
          onChange={(e) => {
            navigate({
              search: (prev) => ({
                ...prev,
                eventId: e.target.value || undefined,
              }),
              replace: true,
              resetScroll: false,
            });
          }}
        >
          {!defaultEvent && (
            <NativeSelectOption value="">Select an event...</NativeSelectOption>
          )}
          {schedule.map((event) => (
            <NativeSelectOption key={event.id} value={event.id}>
              {formatEventDate(event)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      {selectedEventId ? (
        <EventMatchupsScoreTable eventId={selectedEventId} />
      ) : (
        <p className="text-muted-foreground mx-auto max-w-xl">
          Selecciona un evento para comenzar a capturar resultados.
        </p>
      )}
    </div>
  );
}
