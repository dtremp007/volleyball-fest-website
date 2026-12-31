import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "~/components/ui/avatar";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { usePermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { Route } from "~/routes/(authenticated)/seasons/$seasonId/teams";
import { useTRPC } from "~/trpc/react";
import type { RouterOutputs } from "~/trpc/router";
import { ActionsMenu } from "./actions-menu";

export type Team = RouterOutputs["team"]["list"][number];

type TeamFlag = "hasPaid" | "isFarAway";

/**
 * Optimistic handlers for a boolean column: flip the cached list right away,
 * roll that one value back on failure, then resync with the server.
 */
function useOptimisticTeamFlag(teamId: string, flag: TeamFlag) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { seasonId } = Route.useParams();

  const listFilter = { queryKey: trpc.team.list.queryKey({ seasonId }) };
  const detailFilter = {
    queryKey: trpc.team.getForSeason.queryKey({ seasonId, teamId }),
  };

  const setFlag = (value: Team[TeamFlag]) => {
    queryClient.setQueriesData<Team[]>(listFilter, (teams) =>
      teams?.map((team) => (team.id === teamId ? { ...team, [flag]: value } : team)),
    );
  };

  const pendingFlagUpdates = () =>
    queryClient.isMutating({ mutationKey: trpc.team.updateHasPaid.mutationKey() }) +
    queryClient.isMutating({ mutationKey: trpc.team.updateIsFarAway.mutationKey() });

  return {
    onMutate: async (value: boolean) => {
      await Promise.all([
        queryClient.cancelQueries(listFilter),
        queryClient.cancelQueries(detailFilter),
      ]);
      const previous = queryClient
        .getQueriesData<Team[]>(listFilter)
        .flatMap(([, teams]) => teams ?? [])
        .find((team) => team.id === teamId)?.[flag];
      setFlag(Number(value));
      return { previous };
    },
    onSuccess: () => {
      toast.success("Team updated");
    },
    onError: (error: { message: string }, context: { previous?: Team[TeamFlag] }) => {
      // Restore only this value, so other in-flight toggles are left alone.
      if (context.previous !== undefined) setFlag(context.previous);
      toast.error(`Failed to update team: ${error.message}`);
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries(detailFilter),
        // Always mark the list stale, but don't refetch while another save is in
        // flight: that would briefly undo its optimistic value.
        queryClient.invalidateQueries({
          ...listFilter,
          refetchType: pendingFlagUpdates() > 1 ? "none" : "active",
        }),
      ]);
    },
  };
}

function FarAwayCell({ team }: { team: Team }) {
  const trpc = useTRPC();
  const { seasonId } = Route.useParams();
  const { check } = usePermissions();
  const canUpdate = check("team.update");
  const optimistic = useOptimisticTeamFlag(team.id, "isFarAway");

  const updateIsFarAwayMutation = useMutation(
    trpc.team.updateIsFarAway.mutationOptions({
      onMutate: ({ isFarAway }) => optimistic.onMutate(isFarAway),
      onSuccess: optimistic.onSuccess,
      onError: (error, _variables, context) => optimistic.onError(error, context ?? {}),
      onSettled: optimistic.onSettled,
    }),
  );

  const handleCheckedChange = (checked: boolean | "indeterminate") => {
    updateIsFarAwayMutation.mutate({
      seasonId,
      teamId: team.id,
      isFarAway: checked === true,
    });
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
          <Checkbox
            checked={Boolean(team.isFarAway)}
            onCheckedChange={handleCheckedChange}
            disabled={!canUpdate || updateIsFarAwayMutation.isPending}
            aria-label="Far away"
          />
          {updateIsFarAwayMutation.isPending && (
            <Loader2 className="text-muted-foreground ml-1 size-3 animate-spin" />
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent>
        <p>Far away</p>
      </TooltipContent>
    </Tooltip>
  );
}

function HasPaidCell({ team }: { team: Team }) {
  const trpc = useTRPC();
  const { seasonId } = Route.useParams();
  const { check } = usePermissions();
  const canUpdate = check("team.update");
  const optimistic = useOptimisticTeamFlag(team.id, "hasPaid");

  const updateHasPaidMutation = useMutation(
    trpc.team.updateHasPaid.mutationOptions({
      onMutate: ({ hasPaid }) => optimistic.onMutate(hasPaid),
      onSuccess: optimistic.onSuccess,
      onError: (error, _variables, context) => optimistic.onError(error, context ?? {}),
      onSettled: optimistic.onSettled,
    }),
  );

  const handleCheckedChange = (checked: boolean | "indeterminate") => {
    updateHasPaidMutation.mutate({
      seasonId,
      teamId: team.id,
      hasPaid: checked === true,
    });
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
          <Checkbox
            checked={Boolean(team.hasPaid)}
            onCheckedChange={handleCheckedChange}
            disabled={!canUpdate || updateHasPaidMutation.isPending}
            aria-label="Has paid"
          />
          {updateHasPaidMutation.isPending && (
            <Loader2 className="text-muted-foreground ml-1 size-3 animate-spin" />
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent>
        <p>Has paid</p>
      </TooltipContent>
    </Tooltip>
  );
}

export const columns: ColumnDef<Team>[] = [
  {
    id: "select",
    header: ({ table }) => {
      return (
        <Checkbox
          checked={
            table.getIsAllPageRowsSelected() ||
            (table.getIsSomePageRowsSelected() && "indeterminate")
          }
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label="Select all"
        />
      );
    },
    cell: ({ row }) => {
      return (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(checked) => {
            if (checked === "indeterminate") {
              row.toggleSelected();
            } else {
              row.toggleSelected(checked);
            }
          }}
          aria-label="Select row"
        />
      );
    },
    enableSorting: false,
    enableHiding: true,
  },
  {
    header: "Team Name",
    accessorKey: "name",
    meta: {
      className: "w-[200px] min-w-[200px] border-r",
    },
    cell: ({ row }) => {
      const logoUrl = row.original.logoUrl;
      const name = row.original.name;

      return (
        <div className="flex items-center gap-2">
          <Avatar className="size-6">
            {logoUrl && <AvatarImage src={logoUrl} alt={`${name} logo`} />}
            <AvatarFallback className="text-[10px] font-medium">
              {name?.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <span>{name}</span>
        </div>
      );
    },
  },
  {
    id: "categoryId",
    accessorKey: "category.id",
    enableHiding: true,
    enableSorting: false,
  },
  {
    id: "category",
    header: "Category",
    accessorKey: "category.name",
    meta: {
      className: "w-[150px] min-w-[150px]",
    },
    cell: ({ row }) => (
      <span
        className={cn(
          "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
          "bg-primary/10 text-primary",
        )}
      >
        {row.getValue("category")}
      </span>
    ),
  },
  {
    header: "Captain",
    accessorKey: "captainName",
    meta: {
      className: "w-[180px] min-w-[180px]",
    },
    cell: ({ row }) => <span>{row.getValue("captainName")}</span>,
  },
  {
    header: "Captain Number",
    accessorKey: "captainPhone",
    meta: {
      className: "w-[180px] min-w-[180px]",
    },
    cell: ({ row }) => (
      <Button variant="link" asChild>
        <a href={`whatsapp://send?phone=${row.getValue("captainPhone")}`} target="_blank">
          {row.getValue("captainPhone")}
        </a>
      </Button>
    ),
  },
  {
    id: "hasPaid",
    header: "Has Paid",
    accessorKey: "hasPaid",
    meta: {
      className: "w-[80px] min-w-[80px]",
    },
    cell: ({ row }) => <HasPaidCell team={row.original} />,
    enableSorting: false,
    filterFn: (row, _columnId, value: boolean) => Boolean(row.original.hasPaid) === value,
  },
  {
    id: "isFarAway",
    header: "Far Away",
    accessorKey: "isFarAway",
    meta: {
      className: "w-[80px] min-w-[80px]",
    },
    cell: ({ row }) => <FarAwayCell team={row.original} />,
    enableSorting: false,
  },
  {
    id: "comingFrom",
    header: "Coming From",
    accessorKey: "comingFrom",
    meta: {
      className: "w-[180px] min-w-[180px]",
    },
    cell: ({ row }) => <span className="truncate">{row.original.comingFrom || "-"}</span>,
    enableSorting: false,
  },
  {
    id: "actions",
    header: "Actions",
    meta: {
      className: "text-right border-l",
    },
    cell: ({ row }) => {
      return <ActionsMenu team={row.original} />;
    },
  },
];
