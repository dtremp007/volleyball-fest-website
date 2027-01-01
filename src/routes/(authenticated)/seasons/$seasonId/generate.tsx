import {
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { AlertCircle, Loader2, Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlgorithmTuningPanel } from "~/components/schedule/algorithm-tuning-panel";
import { CandidateCompare } from "~/components/schedule/candidate-compare";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Calendar } from "~/components/ui/calendar";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { NativeSelect, NativeSelectOption } from "~/components/ui/native-select";
import { assertPermission } from "~/lib/permix/assert";
import { loadCachedFirst } from "~/lib/query/load-cached-first";
import { formatEventDateForDisplay, getDatePart } from "~/lib/schedule/slot-times";
import {
  getScheduleTemplateForDate,
  SATURDAY_SCHEDULE_TEMPLATE,
  WEEKDAY_SCHEDULE_TEMPLATE,
} from "~/lib/schedule/weekday-templates";
import { useTRPC } from "~/trpc/react";
import {
  DEFAULT_SCHEDULING_WEIGHTS,
  type SchedulingWeights,
} from "~/validators/scheduling.validators";

type CandidateEffort = "low" | "medium" | "high";
type PendingGenerateAction = "schedule" | "candidates";

export const Route = createFileRoute("/(authenticated)/seasons/$seasonId/generate")({
  component: GeneratePage,
  beforeLoad: ({ context }) => {
    assertPermission(context.permix, "schedule.build");
  },
  loader: async ({ params, context }) => {
    const { queryClient, trpc } = context;
    const { seasonId } = params;
    await Promise.all([
      loadCachedFirst(
        queryClient,
        trpc.matchup.getBySeasonId.queryOptions({ seasonId }, { staleTime: 0 }),
      ),
      loadCachedFirst(queryClient, trpc.scheduleConfig.get.queryOptions({ seasonId })),
      loadCachedFirst(queryClient, trpc.season.getById.queryOptions({ id: seasonId })),
      loadCachedFirst(
        queryClient,
        trpc.scheduleConfig.listPresets.queryOptions({ seasonId }),
      ),
      loadCachedFirst(queryClient, trpc.scheduleDraft.list.queryOptions({ seasonId })),
      loadCachedFirst(queryClient, trpc.category.getAll.queryOptions()),
    ]);
  },
});

function toDateStrings(dates: Date[]) {
  return [
    ...new Set(
      dates.map((date) => {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
      }),
    ),
  ];
}

function datesFromEvents(events: Array<{ date: string }>): Date[] {
  const seen = new Set<string>();
  const dates: Date[] = [];

  for (const event of events) {
    const datePart = getDatePart(event.date);
    if (!datePart || seen.has(datePart)) continue;
    seen.add(datePart);

    const date = formatEventDateForDisplay(event.date);
    if (Number.isNaN(date.getTime())) continue;
    dates.push(date);
  }

  return dates.sort((a, b) => a.getTime() - b.getTime());
}

function GeneratePage() {
  const { seasonId } = Route.useParams();
  const navigate = useNavigate();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const candidatesSectionRef = useRef<HTMLDivElement>(null);

  const { data: matchupsData } = useSuspenseQuery(
    trpc.matchup.getBySeasonId.queryOptions({ seasonId }),
  );
  const { data: scheduleConfig } = useSuspenseQuery(
    trpc.scheduleConfig.get.queryOptions({ seasonId }),
  );
  const { data: season } = useSuspenseQuery(
    trpc.season.getById.queryOptions({ id: seasonId }),
  );
  const { data: presets } = useSuspenseQuery(
    trpc.scheduleConfig.listPresets.queryOptions({ seasonId }),
  );
  const { data: drafts = [] } = useQuery(
    trpc.scheduleDraft.list.queryOptions({ seasonId }),
  );
  const { data: categories = [] } = useQuery(trpc.category.getAll.queryOptions());

  const events = useMemo(() => {
    return [...matchupsData.events].sort((a, b) => {
      const byDate = a.date.localeCompare(b.date);
      return byDate !== 0 ? byDate : a.name.localeCompare(b.name);
    });
  }, [matchupsData.events]);

  const activePreset = scheduleConfig?.activePresetId
    ? presets.find((preset) => preset.id === scheduleConfig.activePresetId)
    : undefined;

  const seasonMatchups = matchupsData.matchups;
  const totalMatchups = seasonMatchups.length;
  // Generating replaces every placement, so the server refuses once games are scored.
  const scoredMatchupCount = seasonMatchups.filter((matchup) => matchup.hasScores).length;
  const isLockedByScores = scoredMatchupCount > 0;

  // Form values follow the server (which may still be revalidating) until edited.
  const [editedDates, setEditedDates] = useState<Date[] | null>(null);
  const selectedDates = editedDates ?? datesFromEvents(matchupsData.events);
  const [candidateCount, setCandidateCount] = useState(3);
  const [effort, setEffort] = useState<CandidateEffort>("medium");
  const [editedPresetId, setEditedPresetId] = useState<string | null | undefined>(
    undefined,
  );
  const selectedPresetId =
    editedPresetId === undefined ? (activePreset?.id ?? null) : editedPresetId;
  const [editedWeights, setEditedWeights] = useState<SchedulingWeights | null>(null);
  const weights = editedWeights ?? activePreset?.weights ?? DEFAULT_SCHEDULING_WEIGHTS;
  const [pendingAction, setPendingAction] = useState<PendingGenerateAction | null>(null);

  const hasExistingSchedule = events.length > 0;

  const generateScheduleMutation = useMutation(
    trpc.matchup.generateSchedule.mutationOptions(),
  );
  const generateCandidatesMutation = useMutation(
    trpc.scheduleDraft.generateCandidates.mutationOptions(),
  );

  const selectedDateStrings = toDateStrings(selectedDates);
  const selectedDatesCount = selectedDates.length;
  const weekdayDateCount = selectedDateStrings.filter(
    (date) =>
      getScheduleTemplateForDate(date).gamesPerEvening ===
      WEEKDAY_SCHEDULE_TEMPLATE.gamesPerEvening,
  ).length;
  const saturdayDateCount = selectedDateStrings.filter(
    (date) =>
      getScheduleTemplateForDate(date).gamesPerEvening ===
      SATURDAY_SCHEDULE_TEMPLATE.gamesPerEvening,
  ).length;
  const courtsPerEvent = 2;
  const totalCapacity = selectedDateStrings.reduce(
    (sum, date) =>
      sum + getScheduleTemplateForDate(date).gamesPerEvening * courtsPerEvent,
    0,
  );
  const hasEnoughCapacity = totalCapacity >= totalMatchups;
  const capacityStatus = hasEnoughCapacity ? "sufficient" : "insufficient";
  const isGenerating =
    generateScheduleMutation.isPending || generateCandidatesMutation.isPending;

  const schedulePayload = () => ({
    seasonId,
    dates: selectedDateStrings,
    weights,
  });

  const runGenerateSchedule = async () => {
    if (selectedDates.length === 0) {
      toast.error("Please select at least one date");
      return;
    }

    try {
      const result = await generateScheduleMutation.mutateAsync({
        ...schedulePayload(),
        ...(selectedPresetId ? { presetId: selectedPresetId } : {}),
      });

      if (result.unscheduledCount > 0) {
        toast.success(
          `Scheduled ${result.scheduledCount} matchups. ${result.unscheduledCount} could not be auto-scheduled and were left unscheduled.`,
        );
      } else {
        toast.success(
          `Schedule generated successfully! ${result.scheduledCount} matchups placed.`,
        );
      }
      navigate({
        to: "/seasons/$seasonId/build",
        params: { seasonId },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to generate schedule");
    }
  };

  const runGenerateCandidates = async () => {
    if (selectedDates.length === 0) {
      toast.error("Please select at least one date");
      return;
    }

    const toastId = toast.loading(`Generating ${candidateCount} candidate schedules...`);

    try {
      const result = await generateCandidatesMutation.mutateAsync({
        ...schedulePayload(),
        count: candidateCount,
        effort,
        ...(selectedPresetId ? { presetIds: [selectedPresetId] } : {}),
      });

      queryClient.setQueryData(trpc.scheduleDraft.list.queryKey({ seasonId }), result);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: trpc.scheduleDraft.list.queryKey({ seasonId }),
        }),
        queryClient.invalidateQueries({
          queryKey: trpc.matchup.getBySeasonId.queryKey({ seasonId }),
        }),
      ]);

      toast.success(
        `Generated ${result.length} candidates. Lower quality score is better.`,
        { id: toastId },
      );
      candidatesSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to generate candidates",
        { id: toastId },
      );
    }
  };

  const handleGenerateSchedule = () => {
    if (selectedDates.length === 0) {
      toast.error("Please select at least one date");
      return;
    }
    if (hasExistingSchedule) {
      setPendingAction("schedule");
      return;
    }
    void runGenerateSchedule();
  };

  const handleGenerateCandidates = () => {
    if (selectedDates.length === 0) {
      toast.error("Please select at least one date");
      return;
    }
    if (hasExistingSchedule) {
      setPendingAction("candidates");
      return;
    }
    void runGenerateCandidates();
  };

  const handleConfirmOverwrite = () => {
    const action = pendingAction;
    setPendingAction(null);
    if (action === "schedule") {
      void runGenerateSchedule();
    } else if (action === "candidates") {
      void runGenerateCandidates();
    }
  };

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link
            to="/seasons/$seasonId/configure"
            params={{ seasonId }}
            className="text-muted-foreground hover:text-foreground text-sm font-normal underline-offset-4 hover:underline"
          >
            ← Configure
          </Link>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight">
            Generate Schedule
          </h2>
          <p className="text-muted-foreground mt-2">
            Select dates and configure schedule settings for{" "}
            {season?.name ?? "this season"}
          </p>
        </div>
        {hasExistingSchedule ? (
          <Button asChild variant="outline" className="shrink-0 self-start sm:mt-1">
            <Link to="/seasons/$seasonId/build" params={{ seasonId }}>
              Open Builder
            </Link>
          </Button>
        ) : null}
      </div>

      {isLockedByScores && (
        <div className="bg-destructive/10 border-destructive/20 mb-6 flex items-start gap-2 rounded-md border p-4">
          <AlertCircle className="text-destructive mt-0.5 size-4 shrink-0" />
          <div className="text-destructive text-sm">
            <p className="font-medium">Generating is locked for this season</p>
            <p className="mt-1">
              {scoredMatchupCount} game{scoredMatchupCount === 1 ? " has" : "s have"}{" "}
              scores. Generating would move or remove played games, so use the{" "}
              <Link
                to="/seasons/$seasonId/build"
                params={{ seasonId }}
                className="font-medium underline underline-offset-4"
              >
                schedule builder
              </Link>{" "}
              to add or adjust game nights instead.
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Select Game Dates</CardTitle>
              <CardDescription>
                Choose the dates for game days. You can select multiple dates.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Calendar
                mode="multiple"
                showOutsideDays={false}
                numberOfMonths={3}
                defaultMonth={selectedDates[0] ?? new Date()}
                selected={selectedDates}
                onSelect={(dates) => {
                  if (dates) {
                    setEditedDates(Array.isArray(dates) ? dates : [dates]);
                  }
                }}
                className="rounded-lg border shadow-sm"
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Game Night Rules</CardTitle>
              <CardDescription>
                Start times and slot counts are fixed by day of week.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-medium">Weekdays</p>
                  <p className="text-muted-foreground">Monday–Friday</p>
                </div>
                <p className="text-right">
                  7:00 PM
                  <span className="text-muted-foreground">
                    · {WEEKDAY_SCHEDULE_TEMPLATE.gamesPerEvening} slots
                  </span>
                </p>
              </div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-medium">Saturdays</p>
                  <p className="text-muted-foreground">Full evening</p>
                </div>
                <p className="text-right">
                  4:00 PM
                  <span className="text-muted-foreground">
                    · {SATURDAY_SCHEDULE_TEMPLATE.gamesPerEvening} slots
                  </span>
                </p>
              </div>
            </CardContent>
          </Card>

          <AlgorithmTuningPanel
            seasonId={seasonId}
            weights={weights}
            selectedPresetId={selectedPresetId}
            onWeightsChange={setEditedWeights}
            onSelectedPresetIdChange={setEditedPresetId}
          />
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
              <CardDescription>Schedule generation overview</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Total Matchups</span>
                <Badge variant="secondary">{totalMatchups}</Badge>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Selected Dates</span>
                <Badge variant="secondary">{selectedDatesCount}</Badge>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Weekday Dates</span>
                <Badge variant="secondary">{weekdayDateCount}</Badge>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Saturday Dates</span>
                <Badge variant="secondary">{saturdayDateCount}</Badge>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Courts per Event</span>
                <Badge variant="secondary">{courtsPerEvent}</Badge>
              </div>

              <div className="border-t pt-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-medium">Total Capacity</span>
                  <Badge
                    variant={capacityStatus === "sufficient" ? "default" : "destructive"}
                  >
                    {totalCapacity} slots
                  </Badge>
                </div>
                <p className="text-muted-foreground text-xs">
                  {weekdayDateCount > 0 || saturdayDateCount > 0
                    ? `${weekdayDateCount} weekday${weekdayDateCount === 1 ? "" : "s"} × ${WEEKDAY_SCHEDULE_TEMPLATE.gamesPerEvening} games + ${saturdayDateCount} Saturday${saturdayDateCount === 1 ? "" : "s"} × ${SATURDAY_SCHEDULE_TEMPLATE.gamesPerEvening} games, on ${courtsPerEvent} courts`
                    : "Select dates to see available slots"}
                </p>
              </div>

              {!hasEnoughCapacity && selectedDatesCount > 0 && (
                <div className="bg-destructive/10 border-destructive/20 flex items-start gap-2 rounded-md border p-3">
                  <AlertCircle className="text-destructive mt-0.5 size-4 shrink-0" />
                  <div className="text-destructive text-sm">
                    <p className="font-medium">Low Capacity Warning</p>
                    <p className="mt-1 text-xs">
                      You might need {totalMatchups} slots to schedule all {totalMatchups}{" "}
                      matchups. Unplaced matchups will remain in the unscheduled panel.
                    </p>
                  </div>
                </div>
              )}

              {hasEnoughCapacity && selectedDatesCount > 0 && (
                <div className="flex items-start gap-2 rounded-md border border-green-500/20 bg-green-500/10 p-3">
                  <Sparkles className="mt-0.5 size-4 shrink-0 text-green-600" />
                  <div className="text-sm text-green-600">
                    <p className="font-medium">Ready to Generate</p>
                    <p className="mt-1 text-xs">
                      Capacity seems sufficient to schedule all {totalMatchups} matchups.
                    </p>
                  </div>
                </div>
              )}
            </CardContent>
            <CardFooter className="flex-col items-stretch gap-3">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="candidate-count" className="text-sm font-medium">
                  Number of candidates
                </Label>
                <Input
                  id="candidate-count"
                  type="number"
                  min={2}
                  max={5}
                  value={candidateCount}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isNaN(next)) {
                      return;
                    }
                    setCandidateCount(Math.min(5, Math.max(2, next)));
                  }}
                  className="h-8 w-16"
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="solver-effort" className="text-sm font-medium">
                  Search effort
                </Label>
                <NativeSelect
                  id="solver-effort"
                  value={effort}
                  onChange={(event) => setEffort(event.target.value as CandidateEffort)}
                >
                  <NativeSelectOption value="low">Low</NativeSelectOption>
                  <NativeSelectOption value="medium">Medium</NativeSelectOption>
                  <NativeSelectOption value="high">High</NativeSelectOption>
                </NativeSelect>
              </div>
              <Button
                onClick={handleGenerateCandidates}
                disabled={selectedDatesCount === 0 || isGenerating || isLockedByScores}
                className="w-full"
                size="lg"
              >
                {generateCandidatesMutation.isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Generating candidates...
                  </>
                ) : (
                  <>
                    <Sparkles className="size-4" />
                    Generate candidates
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleGenerateSchedule}
                disabled={selectedDatesCount === 0 || isGenerating || isLockedByScores}
                className="w-full"
              >
                {generateScheduleMutation.isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Generating...
                  </>
                ) : (
                  "Generate Schedule"
                )}
              </Button>
            </CardFooter>
          </Card>
        </div>
      </div>

      <div ref={candidatesSectionRef}>
        <CandidateCompare
          seasonId={seasonId}
          candidates={drafts}
          events={events}
          categories={categories}
          gamesPerEvening={SATURDAY_SCHEDULE_TEMPLATE.gamesPerEvening}
        />
      </div>

      <AlertDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingAction(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Overwrite existing schedule?</AlertDialogTitle>
            <AlertDialogDescription>
              This will replace the current game nights and matchup placements for this
              season. Any manual adjustments you made in the schedule builder will be
              lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleConfirmOverwrite}>
              {pendingAction === "candidates"
                ? "Overwrite and generate candidates"
                : "Overwrite and generate schedule"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
