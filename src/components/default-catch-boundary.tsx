import {
  ErrorComponent,
  type ErrorComponentProps,
  Link,
  rootRouteId,
  useMatch,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { isEnglishPath } from "~/lib/ui-language";
import { Button } from "./ui/button";

export function DefaultCatchBoundary({ error }: Readonly<ErrorComponentProps>) {
  const router = useRouter();
  const isRoot = useMatch({
    strict: false,
    select: (state) => state.id === rootRouteId,
  });

  const english = useRouterState({
    select: (state) => isEnglishPath(state.location.pathname),
  });

  console.error(error);

  return (
    <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-6 p-4">
      {english ? (
        <ErrorComponent error={error} />
      ) : (
        // Raw error messages are technical and in English; keep them in the console.
        <div role="alert" className="text-center">
          <p className="text-lg font-semibold">Algo salió mal</p>
          <p className="text-muted-foreground mt-1">
            No pudimos cargar esta página. Inténtalo de nuevo.
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          onClick={() => {
            router.invalidate();
          }}
        >
          {english ? "Try Again" : "Reintentar"}
        </Button>
        {isRoot ? (
          <Button asChild variant="secondary">
            <Link to="/">{english ? "Home" : "Inicio"}</Link>
          </Button>
        ) : (
          <Button asChild variant="secondary">
            <Link
              to="/"
              onClick={(e) => {
                e.preventDefault();
                window.history.back();
              }}
            >
              {english ? "Go Back" : "Regresar"}
            </Link>
          </Button>
        )}
      </div>
    </div>
  );
}
