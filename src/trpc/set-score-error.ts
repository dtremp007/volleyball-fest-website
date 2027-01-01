import { TRPCError } from "@trpc/server";
import { InvalidMatchupTeamError, MatchupNotFoundError } from "~/lib/db/queries/schedule";

/**
 * Names the refusals that retrying can't fix, so scorecards stop resending them.
 * Everything else, such as a database outage, stays an internal error, which
 * scorecards keep retrying.
 */
export function toSetScoreError(error: unknown) {
  if (error instanceof MatchupNotFoundError) {
    return new TRPCError({ code: "NOT_FOUND", message: error.message });
  }
  if (error instanceof InvalidMatchupTeamError) {
    return new TRPCError({ code: "BAD_REQUEST", message: error.message });
  }
  return error;
}
