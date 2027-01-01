import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CalendarDays } from "lucide-react";
import { Suspense } from "react";
import z from "zod";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { assertPermission } from "~/lib/permix/assert";
import { loadCachedFirst } from "~/lib/query/load-cached-first";
import { formatEventDateForDisplay } from "~/lib/schedule/slot-times";
import { useTRPC } from "~/trpc/react";
import { EventsDataTable, EventsSkeleton } from "../../../../components/tables/events";
import { EventDetailsDrawer } from "../../../../components/tables/events/event-details-drawer";
import {
  PlayoffEventDetailsDrawer,
  PlayoffEventsDataTable,
  PlayoffEventsSkeleton,
} from "../../../../components/tables/playoff-events";

export const Route = createFileRoute("/(authenticated)/seasons/$seasonId/")({
  component: SeasonOverviewPage,
  beforeLoad: ({ context }) => {
    assertPermission(context.permix, "season.update");
  },
  validateSearch: z.object({
    view: z.enum(["events", "playoffs"]).optional(),
    eventId: z.string().optional(),
    playoffEventId: z.string().optional(),
    /** @deprecated Matchups tab removed; kept for URL compatibility */
    matchupId: z.string().optional(),
  }),
  loader: async ({ params, context }) => {
    const { queryClient, trpc } = context;
    const { seasonId } = params;
    await Promise.all([
      loadCachedFirst(queryClient, trpc.season.getById.queryOptions({ id: seasonId })),
      loadCachedFirst(queryClient, trpc.category.getAll.queryOptions()),
      loadCachedFirst(queryClient, trpc.team.list.queryOptions({ seasonId })),
      loadCachedFirst(queryClient, trpc.matchup.getBySeasonId.queryOptions({ seasonId })),
    ]);
  },
});

const stateColors: Record<string, string> = {
  draft: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
  signup_open: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  signup_closed: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  active: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  completed: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
};

const stateLabels: Record<string, string> = {
  draft: "Draft",
  signup_open: "Sign-up Open",
  signup_closed: "Sign-up Closed",
  active: "Active",
  completed: "Completed",
};

function formatDate(dateStr: string) {
  // Parses the parts so a date-only value is not read as UTC (a day early here).
  return formatEventDateForDisplay(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function SeasonOverviewPage() {
  const { seasonId } = Route.useParams();
  const navigate = Route.useNavigate();
  const { view = "events" } = Route.useSearch();
  const trpc = useTRPC();
  const { data: season } = useSuspenseQuery(
    trpc.season.getById.queryOptions({ id: seasonId }),
  );
  const { data: categories } = useSuspenseQuery(trpc.category.getAll.queryOptions());
  const { data: teams } = useSuspenseQuery(trpc.team.list.queryOptions({ seasonId }));
  const {
    data: { matchups },
  } = useSuspenseQuery(trpc.matchup.getBySeasonId.queryOptions({ seasonId }));

  const teamCategoryById = new Map(teams.map((team) => [team.id, team.category.id]));
  const matchupsByCategoryId = new Map<string, number>();
  for (const matchup of matchups) {
    const categoryId = teamCategoryById.get(matchup.teamA.id);
    if (!categoryId) continue;
    matchupsByCategoryId.set(categoryId, (matchupsByCategoryId.get(categoryId) ?? 0) + 1);
  }
  const categoriesWithTeams = categories.filter((category) =>
    teams.some((team) => team.category.id === category.id),
  );

  const handleViewChange = (nextView: string) => {
    if (nextView !== "events" && nextView !== "playoffs") return;
    navigate({
      search: (prev) => ({
        ...prev,
        view: nextView,
        eventId: nextView === "events" ? prev.eventId : undefined,
        playoffEventId: nextView === "playoffs" ? prev.playoffEventId : undefined,
      }),
    });
  };

  // The season layout redirects when the season doesn't exist.
  if (!season) return null;

  return (
    <div className="container mx-auto px-4 py-8">
      {/* Season header info */}
      <div className="mb-8">
        <div className="mb-2 flex items-center gap-3">
          <h2 className="text-2xl font-semibold tracking-tight">Season Overview</h2>
          <Badge
            className={stateColors[season.state] || stateColors.draft}
            variant="secondary"
          >
            {stateLabels[season.state] || season.state}
          </Badge>
        </div>
        <p className="text-muted-foreground flex items-center gap-1.5">
          <CalendarDays className="size-4" />
          {formatDate(season.startDate)} — {formatDate(season.endDate)}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
          <CardDescription>Browse regular-season and playoff events</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <Tabs value={view} onValueChange={handleViewChange}>
            <TabsList>
              <TabsTrigger value="events">Events</TabsTrigger>
              <TabsTrigger value="playoffs">Playoffs</TabsTrigger>
            </TabsList>
          </Tabs>

          {view === "events" ? (
            <Suspense fallback={<EventsSkeleton />}>
              <EventsDataTable seasonId={seasonId} />
            </Suspense>
          ) : (
            <Suspense fallback={<PlayoffEventsSkeleton />}>
              <PlayoffEventsDataTable seasonId={seasonId} />
            </Suspense>
          )}
        </CardContent>
      </Card>

      {categoriesWithTeams.length > 0 && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Matchups</CardTitle>
            <CardDescription>
              View and edit generated pairings for each category
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-border divide-y">
              {categoriesWithTeams.map((category) => {
                const matchupCount = matchupsByCategoryId.get(category.id) ?? 0;
                return (
                  <li
                    key={category.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div>
                      <p className="font-medium">{category.name}</p>
                      <p className="text-muted-foreground text-sm">
                        {matchupCount} matchup{matchupCount !== 1 ? "s" : ""}
                      </p>
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <Link
                        to="/seasons/$seasonId/configure/$categoryId/matchups"
                        params={{ seasonId, categoryId: category.id }}
                      >
                        View matchups
                      </Link>
                    </Button>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <EventDetailsDrawer seasonId={seasonId} />
      <PlayoffEventDetailsDrawer />
    </div>
  );
}
