import { Link, useRouterState } from "@tanstack/react-router";
import { isEnglishPath } from "~/lib/ui-language";
import { Button } from "./ui/button";

export function DefaultNotFound() {
  const english = useRouterState({
    select: (state) => isEnglishPath(state.location.pathname),
  });

  return (
    <div className="space-y-2 p-2">
      <p>
        {english
          ? "The page you are looking for does not exist."
          : "La página que buscas no existe."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => window.history.back()}>
          {english ? "Go back" : "Regresar"}
        </Button>
        <Button asChild variant="secondary">
          <Link to="/">{english ? "Home" : "Inicio"}</Link>
        </Button>
      </div>
    </div>
  );
}
