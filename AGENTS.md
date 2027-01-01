# Volleyball Fest Website — Agent Guide

This document helps AI agents and new contributors understand the project at a glance.

## What This Project Is

**Volleyball Fest** is a web app for managing and publishing a recreational volleyball league in Cuauhtémoc, Mexico. It serves two audiences:

1. **Public visitors** — landing page, team directory, standings, team signup, schedule
2. **Authenticated operators** — invite-only accounts with a global role (`admin` or `scorekeeper`). Admins run the full league workflow; scorekeepers enter scores and can view the teams table read-only.

The app was bootstrapped from [react-tanstarter](https://github.com/dotnize/react-tanstarter) but is now a domain-specific league management platform.

### Core Domain Concepts

| Concept             | Description                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| **Season**          | A league period with states: `draft` → `signup_open` → `signup_closed` → `active` → `completed` |
| **Category**        | Skill/division tier (e.g. recreational levels)                                                  |
| **Group**           | Sub-division within a category for a season (A, B, C…)                                          |
| **Team**            | Registered squad with captain info, logo, unavailable dates, players                            |
| **Matchup**         | Two teams scheduled to play; has scores, court, time slot                                       |
| **Schedule Event**  | A game night (date + start time) containing multiple matchups across courts                     |
| **Schedule Config** | Per-season defaults (start time, games per evening) for auto-generation                         |

### Admin Season Workflow

Typical league operator flow:

```
Create season → Open signup → Teams register (public form)
     → Configure groups (drag teams into groups)
     → Generate matchups + auto-schedule (algorithm)
     → Build schedule (drag-and-drop schedule builder, autosave)
     → Set season to active → Enter scores via scorecard
     → Public pages show standings + schedule
```

Key admin routes under `/seasons/$seasonId/`:

- **`/`** — season overview (events + matchups tabs, PDF links)
- **`/teams`** — teams registered for that season (scorekeepers: read-only)
- **`/scorecard`** — live score entry for that season (admin + scorekeeper)
- **`/configure`** — assign teams to groups (DnD)
- **`/generate`** — generate round-robin matchups and auto-schedule onto dates
- **`/build`** — visual schedule builder (courts, time slots, drag matchups)
- **`/playoffs`** — playoff bracket/overview (admin)
- **`/playoffs/build`** — playoff schedule builder (admin)
- **`/playoffs/scorecard`** — live playoff score entry (admin + scorekeeper)

## Tech Stack

| Layer           | Technology                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------- |
| Framework       | [TanStack Start](https://tanstack.com/start) (React 19 + Vite 8 beta)                                     |
| Routing         | [TanStack Router](https://tanstack.com/router) (file-based)                                               |
| Data fetching   | [TanStack Query](https://tanstack.com/query) + [tRPC v11](https://trpc.io/)                               |
| Forms           | [TanStack Form](https://tanstack.com/form) + Zod                                                          |
| Database        | SQLite via [libsql](https://github.com/tursodatabase/libsql) / [Turso](https://turso.tech/) in production |
| ORM             | [Drizzle ORM](https://orm.drizzle.team/)                                                                  |
| Auth            | [Better Auth](https://www.better-auth.com/) (email/password + GitHub/Google OAuth)                        |
| Styling         | [Tailwind CSS v4](https://tailwindcss.com/) + [shadcn/ui](https://ui.shadcn.com/)                         |
| Server          | [Nitro v3](https://v3.nitro.build/) (alpha) via Vite plugin                                               |
| File storage    | Cloudflare R2 (S3-compatible, team logos)                                                                 |
| PDF             | [@react-pdf/renderer](https://react-pdf.org/)                                                             |
| DnD             | [@dnd-kit](https://dndkit.com/) (schedule builder, group config)                                          |
| Client state    | [Zustand](https://zustand.docs.pmnd.rs/) (schedule builder store)                                         |
| Testing         | [Vitest](https://vitest.dev/)                                                                             |
| Package manager | **pnpm** (preferred; see `package.json` scripts)                                                          |

> **Note:** `README.md` still mentions PostgreSQL from the upstream template. This project uses **Turso/SQLite**.

## Architecture

Follow the layered pattern documented in `.cursor/rules/architecture.md`:

```
Request flow:
  routes/*.tsx  →  tRPC router  →  db/queries  →  db/schema

src/
├── lib/db/schema/*.schema.ts    # Drizzle tables + relations
├── lib/db/queries/*.ts          # Database query functions (db as first arg)
├── validators/*.validators.ts   # Zod schemas
├── trpc/router/*.trpc.ts        # tRPC procedures (publicProcedure / protectedProcedure)
└── routes/*.tsx                 # TanStack Router pages
```

### tRPC Routers

| Router           | Purpose                                                  |
| ---------------- | -------------------------------------------------------- |
| `season`         | Season CRUD and state transitions                        |
| `team`           | Team management, public listing, signup                  |
| `category`       | Category CRUD                                            |
| `group`          | Group assignment per season                              |
| `matchup`        | Matchups, scheduling, scores, standings, public schedule |
| `scheduleConfig` | Per-season scheduling defaults                           |
| `cms`            | Hero/landing page content                                |
| `position`       | Player positions                                         |
| `user`           | List users, create users, update roles                   |

### Auth and roles

Roles are **global** (not per-season), stored on `user.role`. Parse with `parseUserRole` in `src/lib/auth/roles.ts`, which returns `null` (no permissions) for unknown roles. Do not treat every logged-in user as a full admin.

| Role              | Access                                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`admin`**       | Full league operator: seasons, teams (edit), schedule/playoff builders, settings, user management                                                              |
| **`scorekeeper`** | `season.read`, `team.read`, `score.update` only. Teams table is read-only. Nav is Teams + regular/playoff scorecards. Other admin routes redirect to `/admin`. |

Permissions:

- Rule set: `src/lib/permix/permissions.ts` (`rulesForRole()`)
- tRPC: `protectedProcedure` plus `permix.checkMiddleware("…")` in `src/trpc/init.ts` / routers
- Route guards: `assertPermission` in `src/lib/permix/assert.ts`
- UI: `usePermissions().check("team.update")` from `src/hooks/use-permissions.ts`
- Root `beforeLoad` in `src/routes/__root.tsx` calls `permix.setup(rulesForRole(role))`; the same instance is restored in the root component after SSR so `check()` is ready on hydrate
- Last-admin demotion is blocked in `user.updateRole`

- Config: `src/lib/auth/auth.ts` (Better Auth `admin` plugin; `additionalFields.role` is not user-writable at signup)
- Session enforced on `(authenticated)/` routes via `beforeLoad` redirect to `/login`
- Auth API: `src/routes/api/auth.$.ts`
- **Signup is invite-only:** new accounts require `SIGNUP_INVITE_CODE` at `/signup`, checked on the server in `src/lib/auth/auth.ts` (never expose it as a `VITE_` variable). Without it, signup is closed. New accounts get the `scorekeeper` role; an admin promotes them on `/users`. GitHub/Google sign-in works for existing users only. Admins can also create users (email + password + role) on `/users` without the invite code.

## Routes Map

### Public

| Route             | Purpose                                                   |
| ----------------- | --------------------------------------------------------- |
| `/`               | Landing page — hero, upcoming schedule, standings preview |
| `/equipos`        | Public team directory (current active season)             |
| `/posiciones`     | Public standings table                                    |
| `/signup-form`    | Team registration / edit form                             |
| `/signup-success` | Post-signup confirmation                                  |

### Auth pages

| Route     | Purpose        |
| --------- | -------------- |
| `/login`  | Operator login |
| `/signup` | User signup    |

### Authenticated

| Route                                   | Purpose                                                     | Who   |
| --------------------------------------- | ----------------------------------------------------------- | ----- |
| `/admin`                                | Landing: admins → season overview; scorekeepers → scorecard | both  |
| `/seasons`                              | Season list                                                 | admin |
| `/seasons/new`                          | Create season                                               | admin |
| `/seasons/$seasonId`                    | Season overview                                             | admin |
| `/seasons/$seasonId/teams`              | Teams table (scorekeepers: read-only)                       | both  |
| `/seasons/$seasonId/scorecard`          | Live score entry                                            | both  |
| `/seasons/$seasonId/configure`          | Group assignment workflow                                   | admin |
| `/seasons/$seasonId/generate`           | Matchup generation and auto-scheduling                      | admin |
| `/seasons/$seasonId/build`              | Visual schedule builder                                     | admin |
| `/seasons/$seasonId/playoffs`           | Playoff bracket/overview                                    | admin |
| `/seasons/$seasonId/playoffs/build`     | Playoff schedule builder                                    | admin |
| `/seasons/$seasonId/playoffs/scorecard` | Live playoff score entry                                    | both  |
| `/seasons/$seasonId/settings`           | Season settings                                             | admin |
| `/users`                                | List users, change roles, create users                      | admin |
| `/settings`                             | App settings                                                | admin |
| `/dashboard`                            | Legacy dashboard route, not normal season workflow          | admin |

Authenticated league operations are season-scoped. Prefer adding admin pages
that read or mutate season data under `/seasons/$seasonId/*`, and read
`seasonId` from route params instead of search params or hardcoded constants.
The season layout lives at `src/routes/(authenticated)/seasons/$seasonId/route.tsx`
and owns the breadcrumb row plus the horizontal season menu.

### API

| Route               | Purpose                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `/api/trpc/$`       | tRPC handler                                                                                               |
| `/api/auth/$`       | Better Auth handler                                                                                        |
| `/api/upload-image` | R2 image upload (team logos). Admins anytime; anonymous only while a season is `signup_open`, rate limited |
| `/api/event-pdf`    | Event schedule PDF                                                                                         |
| `/api/team-pdf`     | Team roster PDF                                                                                            |

## Development Workflows

### Setup

```bash
pnpm install
cp .env.example .env   # fill in DATABASE_URL, DATABASE_AUTH_TOKEN, auth secrets, R2 vars
pnpm db migrate         # apply SQL migrations in drizzle/
pnpm dev                # http://localhost:3000
```

### Common Commands

| Command                   | Purpose                                                 |
| ------------------------- | ------------------------------------------------------- |
| `pnpm dev`                | Dev server on port 3000                                 |
| `pnpm build`              | Production build                                        |
| `pnpm start`              | Run production server (`.output/server/index.mjs`)      |
| `pnpm check`              | Format + lint + typecheck                               |
| `pnpm test`               | Run Vitest                                              |
| `pnpm db generate`        | Generate SQL from schema changes into `drizzle/`        |
| `pnpm db migrate`         | Apply pending SQL migrations                            |
| `pnpm db studio`          | Drizzle Studio                                          |
| `pnpm auth:generate`      | Regenerate Better Auth schema after auth config changes |
| `pnpm ui add <component>` | Add shadcn/ui component                                 |

### Database Migrations

- Migrations live in `drizzle/`
- Config: `drizzle.config.ts` (Turso dialect, snake_case casing)
- **Always use generate + migrate** after schema changes: `pnpm db generate` then `pnpm db migrate`
- **Do not use `pnpm db push`.** It can propose destructive rebuilds of unrelated tables (e.g. playoff points) instead of a focused SQL migration.

### Code Conventions

- Path alias: `~/` → `src/`
- UUIDs generated in query layer (`uuid` v4), stored as `text` primary keys
- Query naming: `getXs`, `getXById`, `createX`, `updateX`, `deleteX`
- Validator naming: `createXSchema`, `updateXSchema`
- UI: shadcn components in `src/components/ui/`
- Tables: TanStack Table patterns in `src/components/tables/<entity>/`
- Admin season navigation uses full-width header bars with centered wide content
  (`max-w-7xl`, `px-4`) for the main header, season breadcrumbs, and horizontal
  season menu.
- Season breadcrumbs are derived from the current pathname inside the season
  layout. Avoid brittle breadcrumb maps keyed by TanStack file-route ids, because
  route ids can differ from URLs for files such as `playoffs_.build.tsx`.

### Git / PR Workflow

- **`main`** is the default branch — do not commit directly to it
- Create **feature branches** for all work, open a **PR**, merge when ready
- Use `gh pr create` for pull requests
- **No CI** for now — run `pnpm check` locally before opening a PR

### Deployment

- **Hosting:** Vercel (via Nitro v3 Vite plugin)
- **Database:** Turso (libsql web client in production)
- **File storage:** Cloudflare R2 (team logos via `/api/upload-image`)
- **Env vars:** see `src/env/server.ts` and `src/env/client.ts`
- Build: `pnpm build` → run with `pnpm start` locally to smoke-test production output
- Migrations: `vercel.json` runs `pnpm db migrate` before the build on production
  deploys only. Preview deploys share the production Turso database, so they
  must never migrate.

### Language Policy

- **Public pages** (`/`, `/equipos`, `/posiciones`, signup flow): **Spanish** (`es-MX`)
- **Admin area** (`/(authenticated)/*`): **English**
- Do not mix languages within the same surface without explicit request

### Testing Expectations

- Run **`pnpm check`** (format + lint + typecheck) before finishing work
- Vitest exists but is not a gate — only `src/lib/standings/ranking.test.ts` today
- No requirement to add tests unless the task specifically calls for it

## Known Gotchas

- **`season-2026-spring` hardcoded** in some public/auth entry points (`src/routes/index.tsx`, `src/routes/posiciones.tsx`, `src/routes/__root.tsx`, and the auth-page redirect). Prefer resolving the active season dynamically where practical.
- **`.env.example` is stale** — missing R2 vars and Turso `DATABASE_AUTH_TOKEN`; use `src/env/server.ts` as source of truth.
- **Public UI is Spanish** (`es-MX`); **admin UI is English** — see Language Policy above.
- **Tests are minimal** — only `src/lib/standings/ranking.test.ts` exists today.
- **`pnpm db push` is unsafe here** — always `pnpm db generate` + `pnpm db migrate`.

## Project Tree

```
volleyball-fest-website-2/
├── .cursor/rules/
│   └── architecture.md          # Layer conventions (schema → queries → tRPC → routes)
├── drizzle/                       # SQL migrations
│   ├── 0000_init.sql
│   └── 0001_hesitant_king_bedlam.sql
├── public/                        # Static assets (hero, icons, manifest)
├── src/
│   ├── components/
│   │   ├── navbar/                # Public site navigation
│   │   ├── pdf/                   # React-PDF templates (event, team sheets)
│   │   ├── schedule/              # Public schedule display + score table
│   │   ├── schedule-builder/      # Admin drag-and-drop schedule builder (Zustand store)
│   │   ├── standings/             # Standings table components
│   │   ├── tables/                # Admin data tables (events, seasons, teams)
│   │   └── ui/                    # shadcn/ui primitives
│   ├── env/
│   │   ├── client.ts              # Client-safe env (VITE_*)
│   │   └── server.ts              # Server env validation (T3 env + Zod)
│   ├── hooks/                     # use-permissions, use-file-upload, use-image-upload-handler
│   ├── lib/
│   │   ├── auth/                  # Better Auth config, client, roles
│   │   ├── permix/                # RBAC rules, tRPC middleware, route assert
│   │   ├── canvas/                # Schedule image generation
│   │   ├── db/
│   │   │   ├── schema/            # Drizzle schemas (auth, cms, schedule, team)
│   │   │   ├── queries/           # Query functions per domain
│   │   │   └── index.ts           # DB client (libsql dev / libsql web prod)
│   │   ├── standings/             # Ranking algorithm + tests
│   │   └── unavailable-dates.ts   # Team date availability parsing
│   ├── routes/
│   │   ├── (auth-pages)/          # login, signup
│   │   ├── (authenticated)/       # Admin area (season-scoped workflows, settings)
│   │   ├── api/                   # tRPC, auth, upload, PDF endpoints
│   │   ├── __root.tsx             # Root layout
│   │   ├── index.tsx              # Public landing page
│   │   ├── equipos.tsx            # Public teams page
│   │   ├── posiciones.tsx         # Public standings page
│   │   ├── signup-form.tsx        # Team registration
│   │   └── signup-success.tsx
│   ├── trpc/
│   │   ├── router/                # tRPC routers (*.trpc.ts)
│   │   ├── init.ts                # Procedures, context, router factory
│   │   └── react.tsx              # Client hooks (useTRPC)
│   ├── validators/                # Zod schemas per domain
│   ├── routeTree.gen.ts           # Generated route tree (do not edit)
│   ├── router.tsx
│   └── styles.css
├── components.json                # shadcn/ui config
├── drizzle.config.ts
├── eslint.config.js
├── package.json
├── tsconfig.json
├── vite.config.ts
└── vitest.config.ts
```

## Related Docs

- `.cursor/rules/architecture.md` — detailed layer conventions with code examples
- `README.md` — upstream TanStarter setup (partially outdated for this fork)
- `src/components/navbar/README.md` — navbar component notes
