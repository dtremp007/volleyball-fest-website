// https://tanstack.com/router/latest/docs/framework/react/start/getting-started#the-root-of-your-application

import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { createTRPCClient, httpBatchStreamLink, loggerLink } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { createPermix } from "permix";
import superjson from "superjson";
import { DefaultCatchBoundary } from "~/components/default-catch-boundary";
import { DefaultNotFound } from "~/components/default-not-found";
import type { PermissionsDefinition } from "~/lib/permix/permissions";
import { deniedRules } from "~/lib/permix/permissions";
import { getUrl } from "~/lib/utils";
import { TRPCProvider } from "~/trpc/react";
import { pickForwardedHeaders } from "~/trpc/request-headers";
import type { AppRouter } from "~/trpc/router";
import { routeTree } from "./routeTree.gen";

// Browser requests are same-origin and carry cookies on their own. Only SSR calls
// need the incoming request's headers passed on.
const getHeaders = createIsomorphicFn()
  .server(() => pickForwardedHeaders(getRequestHeaders()))
  .client((): Record<string, string> => ({}));

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30 * 1000 },
      dehydrate: { serializeData: superjson.serialize },
      hydrate: { deserializeData: superjson.deserialize },
    },
  });

  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      loggerLink({
        enabled: (op) =>
          process.env.NODE_ENV === "development" ||
          (op.direction === "down" && op.result instanceof Error),
      }),
      httpBatchStreamLink({
        transformer: superjson,
        url: getUrl(),
        headers: () => getHeaders(),
      }),
    ],
  });

  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });

  const permix = createPermix<PermissionsDefinition>(deniedRules);

  const router = createRouter({
    context: { queryClient, trpc, permix },
    routeTree,
    defaultPreload: "intent",
    defaultPendingMs: 120,
    defaultErrorComponent: DefaultCatchBoundary,
    defaultNotFoundComponent: () => <DefaultNotFound />,
    scrollRestoration: true,
    Wrap: (props: { children: React.ReactNode }) => {
      return (
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          {props.children}
        </TRPCProvider>
      );
    },
  });
  setupRouterSsrQueryIntegration({
    router,
    queryClient,
  });

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
