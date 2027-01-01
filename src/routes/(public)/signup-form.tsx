import { useForm, useStore } from "@tanstack/react-form";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useMutation } from "@tanstack/react-query";
import { Plus, Trash } from "lucide-react";
import AvatarUpload from "~/components/avatar-upload";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { NativeSelect } from "~/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import { Textarea } from "~/components/ui/textarea";
import { clearSignupDraft, readSignupDraft, writeSignupDraft } from "~/lib/signup-draft";
import { useTRPC } from "~/trpc/react";
import { signupFormSchema } from "~/validators/signup-form.validators";

export const Route = createFileRoute("/(public)/signup-form")({
  component: SignupFormPage,
  errorComponent: SignupFormError,
  pendingComponent: SignupFormPending,
  loader: async ({ context }) => {
    const [categories, positions, publicContext] = await Promise.all([
      context.queryClient.fetchQuery(context.trpc.category.getAll.queryOptions()),
      context.queryClient.fetchQuery(context.trpc.position.getAll.queryOptions()),
      context.queryClient.fetchQuery(context.trpc.season.getPublicContext.queryOptions()),
    ]);
    return { season: publicContext.registrationSeason, categories, positions };
  },
});

function SignupFormPage() {
  const trpc = useTRPC();
  const { season: currentSeason, categories, positions } = Route.useLoaderData();
  const registerMutation = useMutation(trpc.team.register.mutationOptions());
  const navigate = useNavigate();

  const formRef = useRef<HTMLFormElement>(null);
  const [invalidAttempt, setInvalidAttempt] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  // Remounting the upload is the only way to drop its local image preview.
  const [resetCount, setResetCount] = useState(0);
  const [defaultValues] = useState(() => ({
    name: "",
    categoryId: categories?.[0]?.id ?? "",
    logoUrl: "",
    captainName: "",
    captainPhone: "",
    coCaptainName: "",
    coCaptainPhone: "",
    players: [{ name: "", jerseyNumber: "", positionId: positions?.[0]?.id ?? "" }],
    unavailableDates: ["", ""],
    comingFrom: undefined as string | undefined,
    notes: undefined as string | undefined,
    isFarAway: false,
    acceptTerms: false,
    acceptCost: false,
  }));

  const form = useForm({
    defaultValues,
    // Submitting again must show what is missing instead of doing nothing.
    canSubmitWhenInvalid: true,
    validators: {
      onSubmit: signupFormSchema,
    },
    onSubmitInvalid() {
      setInvalidAttempt((attempt) => attempt + 1);
      toast.error("Revisa los campos marcados antes de enviar.");
    },
    onSubmit: async ({ value, formApi }) => {
      try {
        await registerMutation.mutateAsync({
          ...value,
          notes: value.notes ?? undefined,
        });

        formApi.reset();
        if (currentSeason) clearSignupDraft(currentSeason.id);
        navigate({ to: "/signup-success" });

        toast.success("¡Inscripción enviada!", {
          description: "Hemos recibido los detalles de tu equipo.",
        });
      } catch (error) {
        console.error(error);
        toast.error("No se pudo enviar la inscripción. Por favor, inténtalo de nuevo.");
      }
    },
  });

  const seasonId = currentSeason?.id;

  // Restore after hydration (the server has no localStorage), then keep saving.
  useEffect(() => {
    if (!seasonId) return;
    const draft = readSignupDraft(seasonId, {
      categoryIds: categories.map((category) => category.id),
      positionIds: positions.map((position) => position.id),
    });
    if (draft) {
      form.reset({ ...defaultValues, ...draft }, { keepDefaultValues: true });
    }
    return form.store.subscribe(() => {
      writeSignupDraft(seasonId, form.state.values, defaultValues);
    });
  }, [seasonId, categories, positions, defaultValues, form]);

  useEffect(() => {
    if (!invalidAttempt) return;
    const frame = requestAnimationFrame(() => {
      const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      field?.scrollIntoView({ behavior: "smooth", block: "center" });
      field?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [invalidAttempt]);

  const clearForm = () => {
    form.reset();
    if (seasonId) clearSignupDraft(seasonId);
    setResetCount((count) => count + 1);
  };

  const logoValue = useStore(form.store, (state) => state.values.logoUrl);

  if (!currentSeason) return <SignupClosed />;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-2 py-6">
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl font-bold">Inscripción de Equipos</h1>
        </div>
        <p className="sr-only">
          Proporciona los detalles de tu equipo, plantilla y disponibilidad.
        </p>
      </div>

      <form
        ref={formRef}
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          form.handleSubmit();
        }}
      >
        <form.Subscribe
          selector={(state) => ({
            attempts: state.submissionAttempts,
            fieldMeta: state.fieldMeta,
          })}
          children={({ attempts, fieldMeta }) => {
            const problems = attempts ? listProblems(fieldMeta) : [];
            if (!problems.length) return null;
            return (
              <div
                role="alert"
                className="border-destructive/50 bg-destructive/10 rounded-lg border p-4 text-sm"
              >
                <p className="text-destructive font-semibold">
                  No se pudo enviar. Revisa lo siguiente:
                </p>
                <ul className="mt-2 list-disc pl-5">
                  {problems.map((problem) => (
                    <li key={problem.field}>
                      {problem.label}: {problem.message}
                    </li>
                  ))}
                </ul>
              </div>
            );
          }}
        />

        <Card>
          <CardHeader>
            <CardTitle>Detalles del Equipo</CardTitle>
          </CardHeader>
          <CardContent>
            <FieldGroup className="gap-6">
              <div className="flex flex-col items-start gap-3">
                <Label htmlFor="logoUrl">Logo</Label>
                <AvatarUpload
                  key={resetCount}
                  initialUrl={logoValue || undefined}
                  onUploadSuccess={(url) => form.setFieldValue("logoUrl", url)}
                  locale="es"
                  disabled={registerMutation.isPending}
                />
              </div>
              <form.Field
                name="name"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid} className="w-full">
                      <FieldLabel htmlFor={field.name}>Nombre del equipo</FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="Los Clavados"
                        autoComplete="organization"
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />

              <form.Field
                name="categoryId"
                children={(field) => {
                  return (
                    <RadioGroup
                      className="gap-2"
                      value={field.state.value}
                      onValueChange={(value) => field.handleChange(value)}
                    >
                      {categories?.map((category) => {
                        return (
                          <FieldLabel
                            key={`category-${category.id}`}
                            htmlFor={`category-${category.id}`}
                          >
                            <Field orientation="horizontal">
                              <FieldContent>
                                <FieldTitle>{category.name}</FieldTitle>
                                <FieldDescription>
                                  {category.description}
                                </FieldDescription>
                              </FieldContent>
                              <RadioGroupItem
                                value={category.id}
                                id={`category-${category.id}`}
                              />
                            </Field>
                          </FieldLabel>
                        );
                      })}
                    </RadioGroup>
                  );
                }}
              />

              <form.Field
                name="captainName"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Capitán</FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="Juan Pérez"
                        autoComplete="name"
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />
              <form.Field
                name="captainPhone"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Teléfono del capitán</FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="625-123-4567"
                        autoComplete="tel"
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />
              <form.Field
                name="coCaptainName"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Co-capitán</FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="María González"
                        autoComplete="name"
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />
              <form.Field
                name="coCaptainPhone"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>
                        Teléfono del co-capitán
                      </FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="625-987-6543"
                        autoComplete="tel"
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Jugadores</CardTitle>
            <CardDescription>
              Agrega tu plantilla. Usa el menú desplegable para seleccionar la posición de
              cada jugador.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form.Field
              name="players"
              mode="array"
              children={(field) => {
                const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid;

                return (
                  <FieldGroup className="gap-5">
                    <div className="flex flex-col gap-4">
                      {field.state.value.map((_, index) => (
                        <fieldset
                          key={`player-${index}`}
                          className="flex items-start gap-3 rounded-lg pb-4"
                        >
                          <legend className="sr-only">Jugador {index + 1}</legend>
                          <div className="grid w-full grid-cols-3 items-start gap-3">
                            <form.Field
                              name={`players[${index}].name`}
                              children={(nameField) => {
                                const invalid =
                                  nameField.state.meta.isTouched &&
                                  !nameField.state.meta.isValid;
                                return (
                                  <Field data-invalid={invalid} className="col-span-3">
                                    <FieldLabel htmlFor={nameField.name}>
                                      Jugador {index + 1}: nombre completo
                                    </FieldLabel>
                                    <Input
                                      id={nameField.name}
                                      name={nameField.name}
                                      value={nameField.state.value}
                                      onBlur={nameField.handleBlur}
                                      onChange={(e) =>
                                        nameField.handleChange(e.target.value)
                                      }
                                      aria-invalid={invalid}
                                      placeholder="Nombre completo"
                                      autoComplete="name"
                                    />
                                    {invalid && (
                                      <FieldError errors={nameField.state.meta.errors} />
                                    )}
                                  </Field>
                                );
                              }}
                            />
                            <form.Field
                              name={`players[${index}].positionId`}
                              children={(positionField) => (
                                <Field className="col-span-3 md:col-span-2">
                                  <FieldLabel htmlFor={positionField.name}>
                                    Posición
                                  </FieldLabel>
                                  <NativeSelect
                                    id={positionField.name}
                                    name={positionField.name}
                                    value={positionField.state.value}
                                    onBlur={positionField.handleBlur}
                                    onChange={(e) =>
                                      positionField.handleChange(e.target.value)
                                    }
                                  >
                                    {positions?.map((option) => (
                                      <option key={option.id} value={option.id}>
                                        {option.name}
                                      </option>
                                    ))}
                                  </NativeSelect>
                                </Field>
                              )}
                            />
                            <form.Field
                              name={`players[${index}].jerseyNumber`}
                              children={(numberField) => {
                                const invalid =
                                  numberField.state.meta.isTouched &&
                                  !numberField.state.meta.isValid;
                                return (
                                  <Field
                                    data-invalid={invalid}
                                    className="col-span-3 md:col-span-1"
                                  >
                                    <FieldLabel htmlFor={numberField.name}>
                                      Número de camiseta
                                    </FieldLabel>
                                    <Input
                                      id={numberField.name}
                                      name={numberField.name}
                                      value={numberField.state.value}
                                      type="number"
                                      min={0}
                                      onBlur={numberField.handleBlur}
                                      onChange={(e) =>
                                        numberField.handleChange(e.target.value)
                                      }
                                      aria-invalid={invalid}
                                    />
                                    {invalid && (
                                      <FieldError
                                        errors={numberField.state.meta.errors}
                                      />
                                    )}
                                  </Field>
                                );
                              }}
                            />
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            aria-label={`Quitar jugador ${index + 1}`}
                            onClick={() => field.removeValue(index)}
                            disabled={field.state.value.length === 1}
                          >
                            <Trash className="size-4" />
                          </Button>
                        </fieldset>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() =>
                          field.pushValue({
                            name: "",
                            jerseyNumber: "",
                            positionId: positions?.[0]?.id ?? "",
                          })
                        }
                      >
                        <Plus className="size-4" />
                        Agregar jugador
                      </Button>
                    </div>
                    {isInvalid && <FieldError errors={field.state.meta.errors} />}
                  </FieldGroup>
                );
              }}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Disponibilidad y Ubicación</CardTitle>
            <CardDescription>
              Dinos cuándo no puedes jugar y dónde se encuentra el equipo.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup className="gap-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <form.Field
                  name="unavailableDates[0]"
                  children={(field) => {
                    const isInvalid =
                      field.state.meta.isTouched && !field.state.meta.isValid;
                    return (
                      <Field data-invalid={isInvalid}>
                        <FieldLabel htmlFor={field.name}>
                          Fecha no disponible 1
                        </FieldLabel>
                        <Input
                          id={field.name}
                          name={field.name}
                          type="date"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                          aria-invalid={isInvalid}
                        />
                        {isInvalid && <FieldError errors={field.state.meta.errors} />}
                      </Field>
                    );
                  }}
                />
                <form.Field
                  name="unavailableDates[1]"
                  children={(field) => {
                    const isInvalid =
                      field.state.meta.isTouched && !field.state.meta.isValid;
                    return (
                      <Field data-invalid={isInvalid}>
                        <FieldLabel htmlFor={field.name}>
                          Fecha no disponible 2
                        </FieldLabel>
                        <Input
                          id={field.name}
                          name={field.name}
                          type="date"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                          aria-invalid={isInvalid}
                        />
                        {isInvalid && <FieldError errors={field.state.meta.errors} />}
                      </Field>
                    );
                  }}
                />
              </div>

              <form.Field
                name="comingFrom"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>
                        ¿De dónde viene la mayoría del equipo? Tomaremos esto en cuenta al
                        programar los juegos.
                      </FieldLabel>
                      <Textarea
                        id={field.name}
                        name={field.name}
                        value={field.state.value ?? ""}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="Cuauhtémoc, Corredor, Jagüeyes, etc."
                        rows={3}
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />
              <form.Field
                name="notes"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Notas</FieldLabel>
                      <Textarea
                        id={field.name}
                        name={field.name}
                        value={field.state.value ?? ""}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        aria-invalid={isInvalid}
                        placeholder="Notas adicionales"
                        rows={3}
                      />
                      {isInvalid && <FieldError errors={field.state.meta.errors} />}
                    </Field>
                  );
                }}
              />

              <form.Field
                name="acceptTerms"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <div className="flex items-start gap-3">
                        <Checkbox
                          id={field.name}
                          checked={field.state.value}
                          onCheckedChange={(checked) =>
                            field.handleChange(checked as boolean)
                          }
                          onBlur={field.handleBlur}
                          aria-invalid={isInvalid}
                        />
                        <div className="flex flex-col gap-1">
                          <Label
                            htmlFor={field.name}
                            className="cursor-pointer text-sm font-normal"
                          >
                            Acepto que la información proporcionada es correcta y será
                            utilizada únicamente para la administración del torneo de
                            voleibol. También acepto aparecer en cualquier medio de
                            comunicación que se capture durante el evento.
                          </Label>
                          {isInvalid && <FieldError errors={field.state.meta.errors} />}
                        </div>
                      </div>
                    </Field>
                  );
                }}
              />

              <form.Field
                name="acceptCost"
                children={(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <div className="flex items-start gap-3">
                        <Checkbox
                          id={field.name}
                          checked={field.state.value}
                          onCheckedChange={(checked) =>
                            field.handleChange(checked as boolean)
                          }
                          onBlur={field.handleBlur}
                          aria-invalid={isInvalid}
                        />
                        <div className="flex flex-col gap-1">
                          <Label
                            htmlFor={field.name}
                            className="cursor-pointer text-sm font-normal"
                          >
                            <span>
                              Entiendo que al inscribirme, el costo es de{" "}
                              <strong>$3,500 MXN</strong> por equipo.
                            </span>
                          </Label>
                          {isInvalid && <FieldError errors={field.state.meta.errors} />}
                        </div>
                      </div>
                    </Field>
                  );
                }}
              />
            </FieldGroup>
          </CardContent>
          <CardFooter className="flex justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmClear(true)}
              disabled={registerMutation.isPending}
            >
              Limpiar
            </Button>
            <form.Subscribe
              selector={(state) => state.isSubmitting}
              children={(isSubmitting) => (
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? "Enviando..." : "Enviar inscripción"}
                </Button>
              )}
            />
          </CardFooter>
        </Card>
      </form>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="¿Borrar el formulario?"
        description="Se eliminará todo lo que has escrito. Esta acción no se puede deshacer."
        cancelLabel="Cancelar"
        confirmLabel="Sí, borrar todo"
        destructive
        onConfirm={clearForm}
      />
    </div>
  );
}

const fieldLabels: Record<string, string> = {
  name: "Nombre del equipo",
  logoUrl: "Logo",
  categoryId: "Categoría",
  captainName: "Capitán",
  captainPhone: "Teléfono del capitán",
  coCaptainName: "Co-capitán",
  coCaptainPhone: "Teléfono del co-capitán",
  players: "Jugadores",
  comingFrom: "Procedencia",
  notes: "Notas",
  acceptTerms: "Términos",
  acceptCost: "Costo de inscripción",
};

function problemLabel(field: string) {
  const player = /^players\[(\d+)\]\.(name|jerseyNumber)$/.exec(field);
  if (player) {
    const detail = player[2] === "name" ? "nombre" : "número de camiseta";
    return `Jugador ${Number(player[1]) + 1}, ${detail}`;
  }
  return fieldLabels[field] ?? field;
}

function listProblems(
  fieldMeta: Partial<Record<string, { errors?: unknown[] } | undefined>>,
) {
  return Object.entries(fieldMeta).flatMap(([field, meta]) => {
    const error = meta?.errors?.find(Boolean) as { message?: string } | undefined;
    return error?.message
      ? [{ field, label: problemLabel(field), message: error.message }]
      : [];
  });
}

function SignupFormPending() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-bold">Inscripción de Equipos</h1>
      </div>
    </div>
  );
}

// A failed load says nothing about whether registration is open, so offer a retry.
function SignupFormError() {
  const router = useRouter();
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-bold">Inscripción de Equipos</h1>
      </div>
      <Card role="alert">
        <CardHeader>
          <CardTitle>No pudimos cargar el formulario</CardTitle>
          <CardDescription>
            Revisa tu conexión a internet e inténtalo de nuevo.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button type="button" onClick={() => router.invalidate()}>
            Reintentar
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

function SignupClosed() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-bold">Inscripción de Equipos</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Inscripciones Cerradas</CardTitle>
          <CardDescription>
            No hay inscripciones abiertas en este momento.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
