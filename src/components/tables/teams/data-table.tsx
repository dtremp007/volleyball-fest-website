import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type ColumnFiltersState,
  type RowSelectionState,
  type SortingState,
  type VisibilityState,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableRow,
} from "~/components/ui/table";
import { usePermissions } from "~/hooks/use-permissions";
import { Route } from "~/routes/(authenticated)/seasons/$seasonId/teams";
import { useTRPC } from "~/trpc/react";
import { BottomBarWrapper } from "./bottom-bar";
import { columns } from "./columns";
import { EmptyState, NoResults } from "./empty-states";
import { TeamRow } from "./row";
import { TableHeader } from "./table-header";

export function TeamsDataTable() {
  "use no memo";
  const trpc = useTRPC();
  const navigate = useNavigate();
  const { seasonId } = Route.useParams();
  const { categoryId, hasPaid } = Route.useSearch();

  const [sorting, setSorting] = useState<SortingState>([]);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({
    categoryId: false, // Hidden column used only for filtering
  });

  // Fetch all teams for the season (no categoryId filter)
  const { data: teams } = useSuspenseQuery(trpc.team.list.queryOptions({ seasonId }));
  const { check } = usePermissions();
  const canUpdate = check("team.update");
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const removeMutation = useMutation(trpc.team.removeFromSeason.mutationOptions());
  const [isDeleting, setIsDeleting] = useState(false);

  // Compute column filters from URL search params
  const columnFilters: ColumnFiltersState = useMemo(() => {
    const filters: ColumnFiltersState = [];
    if (categoryId) filters.push({ id: "categoryId", value: categoryId });
    if (hasPaid === "paid") filters.push({ id: "hasPaid", value: true });
    if (hasPaid === "unpaid") filters.push({ id: "hasPaid", value: false });
    return filters;
  }, [categoryId, hasPaid]);

  const tableData = useMemo(() => teams ?? [], [teams]);

  const table = useReactTable({
    data: tableData,
    columns,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: setSorting,
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange: setColumnVisibility,
    state: {
      sorting,
      rowSelection,
      columnVisibility: {
        ...columnVisibility,
        categoryId: false,
        select: canUpdate,
        actions: canUpdate,
      },
      columnFilters,
    },
  });

  const selectedCount = Object.keys(rowSelection).length;
  const showBottomBar = selectedCount > 0;

  // Get current sort state
  const sortColumn = sorting[0]?.id;
  const sortDirection = sorting[0]?.desc ? "desc" : sorting[0] ? "asc" : null;

  const handleSort = (column: string) => {
    const currentSort = sorting[0];
    if (currentSort?.id === column) {
      if (currentSort.desc) {
        // If already descending, clear sort
        setSorting([]);
      } else {
        // If ascending, switch to descending
        setSorting([{ id: column, desc: true }]);
      }
    } else {
      // New column, start with ascending
      setSorting([{ id: column, desc: false }]);
    }
  };

  const handleClearSelection = () => {
    setRowSelection({});
  };

  const handleDeleteSelected = async () => {
    setIsDeleting(true);
    const failed: RowSelectionState = {};
    let removed = 0;
    let reason = "";
    // One at a time: each removal is its own database transaction.
    for (const teamId of Object.keys(rowSelection)) {
      try {
        await removeMutation.mutateAsync({ seasonId, teamId });
        removed += 1;
      } catch (error) {
        failed[teamId] = true;
        reason = error instanceof Error ? error.message : "";
      }
    }
    await queryClient.invalidateQueries({
      queryKey: trpc.team.list.queryKey({ seasonId }),
    });
    // Teams that could not be removed stay selected.
    setRowSelection(failed);
    setIsDeleting(false);

    const failedCount = Object.keys(failed).length;
    if (removed) toast.success(`Removed ${removed} team${removed === 1 ? "" : "s"}`);
    if (failedCount) {
      toast.error(
        `Could not remove ${failedCount} team${failedCount === 1 ? "" : "s"}. ${reason}`,
      );
    }
  };

  const handleClearFilters = () => {
    navigate({
      to: "/seasons/$seasonId/teams",
      params: { seasonId },
      search: { categoryId: undefined, hasPaid: undefined },
    });
  };

  // No teams at all for this season
  if (!tableData.length) {
    return <EmptyState />;
  }

  // Teams exist but none match the current filter
  const filteredRows = table.getFilteredRowModel().rows;
  if ((categoryId || hasPaid) && filteredRows.length === 0) {
    return <NoResults onClearFilters={handleClearFilters} />;
  }

  return (
    <div className="w-full">
      <div className="border-border overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader
            table={table}
            sortColumn={sortColumn}
            sortDirection={sortDirection}
            onSort={handleSort}
          />

          <TableBody className="border-r-0 border-l-0">
            {table.getRowModel().rows.map((row) => (
              <TeamRow key={row.id} row={row} />
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={Math.max(table.getVisibleLeafColumns().length - 1, 1)}>
                Total teams
              </TableCell>
              <TableCell className="text-right">
                {table.getFilteredRowModel().rows.length}
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>

      <BottomBarWrapper
        show={canUpdate && showBottomBar}
        selectedCount={selectedCount}
        selectedTeamIds={Object.keys(rowSelection)}
        onClearSelection={handleClearSelection}
        onDeleteSelected={() => setConfirmDelete(true)}
        isDeleting={isDeleting}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Remove ${selectedCount} team${selectedCount === 1 ? "" : "s"} from this season?`}
        description="Teams that are not registered in any other season are deleted permanently. Teams that already have matchups will not be removed."
        confirmLabel="Remove from season"
        destructive
        onConfirm={handleDeleteSelected}
      />
    </div>
  );
}
