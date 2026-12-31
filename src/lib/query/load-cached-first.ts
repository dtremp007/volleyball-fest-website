import {
  noop,
  type QueryClient,
  type QueryExecuteOptions,
  type QueryKey,
} from "@tanstack/react-query";

/**
 * Stale-while-revalidate for route loaders: resolve cached data right away and
 * refresh it in the background if stale. Only a cold cache (SSR, first visit)
 * waits on the network.
 *
 * Loader results are a snapshot, so components must read the same query with
 * `useQuery` / `useSuspenseQuery` to see the background refresh.
 */
export async function loadCachedFirst<TData, TError, TQueryKey extends QueryKey>(
  queryClient: QueryClient,
  options: QueryExecuteOptions<TData, TError, TData, TData, TQueryKey>,
): Promise<TData> {
  const cached = queryClient.getQueryData<TData>(options.queryKey);
  if (cached === undefined) return queryClient.query(options);

  void queryClient.query(options).catch(noop);
  return cached;
}
