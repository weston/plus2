# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Plus2 — a real-time competitive Rubik's cube racing platform. Players race head-to-head
(first to three wins, with draws replayed) with live opponent cube visualization, ELO/MMR matchmaking, and leagues.
When no human is available, the ranked flow falls back to **ghost races** (replays of
recorded solves). There are also solo/practice and challenge (private code) modes.

## Monorepo layout

npm workspaces, three packages:

- `packages/shared` — TypeScript types + game constants + pure logic (ELO, leagues,
  badges, scramble lengths). The **socket contract** lives here as `ClientEvents` /
  `ServerEvents` interfaces. Both apps import it as `@plus2/shared`.
- `apps/api` — NestJS backend (REST + Socket.IO). Global route prefix `/api` (except `/health`).
- `apps/web` — Next.js 14 App Router frontend (React 18, TailwindCSS, Zustand, csTimer).

### Build ordering matters

`@plus2/shared` compiles to `dist/` and **must be built before** the api or web build
will typecheck against it. The root `build` script and Vercel/Docker configs all build
shared first. After editing `packages/shared`, run `npm run build -w packages/shared`
(or `npm run dev -w packages/shared` to watch) or downstream builds use stale types.

## Commands

```bash
npm ci
npm run build -w @plus2/shared
npm run dev                        # api + web together (concurrently)
npm run dev:api                    # NestJS watch, :3001
npm run dev:web                    # Next.js, :3000
npm run build                      # shared → api → web, in order
npm run lint                       # eslint api + next lint web

npm test                          # build shared + API and run isolated tests
npm run test:play                 # Chromium flows, including guest bot and live rematches
npm run db:seed                   # fill missing stats and key profiles
npm run db:migrate                # build shared + API and migrate
```

See [the verification guide](README.md#verification) for the PostgreSQL and Chromium test options.

## Database

The API defaults to SQLite. The example environment file explicitly selects PostgreSQL to match Docker Compose. Both drivers use startup migrations, including a baseline schema for fresh databases. Changes to entities need a migration. Automatic schema synchronization is disabled to preserve expression indexes.

## Real-time architecture — one gateway

`apps/api/src/matchmaking/matchmaking.gateway.ts` (~2600 lines) is a **single monolithic
Socket.IO gateway** on the `/game` namespace that handles *everything* live:
matchmaking queue, live match lifecycle, solo sessions, ghost races, challenges, and
chat. All `@SubscribeMessage` handlers are here. Match state lives in in-memory `Map`s
keyed by `matchId` (storing userIds, not socket refs, so it survives reconnects).

Key gameplay rules baked into the gateway:
- Rotation moves (`x/y/z`) don't start the solve timer; the first face turn does.
- Per-round `playerNDone` flags drop trailing move inputs after a solve is recorded.
- Monotonic clocks are used for duration/anti-cheat math; wall-clock timestamps are the
  shared replay timestamps. Clients periodically emit `clock_sync`.

### Frontend socket layer

One **shared `/game` socket singleton** for the whole app (`apps/web/src/hooks/useSocket.ts`),
stashed on `globalThis` and kept across page navigation — do not create per-page sockets
(it caused disconnect/reconnect churn at match start). Event handlers write into Zustand
stores (`stores/game.ts`, `auth.ts`, `challenge.ts`, `chatroom.ts`, `cubePrefs.ts`), so
they're registered once per socket, not per component. `useSoloSocket` / `useGhostRaceSocket`
are mode-specific wrappers. Cube rendering uses the vendored csTimer scripts via `TwistyCube.tsx`.

## Conventions & gotchas

- The shared package includes 2×2–5×5. The web play loop uses 3×3. The practice
  bot at `/zen/race` runs locally with no matchmaking or rating changes.
- Elo K-factors, league thresholds, ghost rating rules, badges and inspection
  timing live in `packages/shared/src/index.ts`.
- The API uses JWT access and refresh tokens. Production startup requires both
  `JWT_SECRET` and `JWT_REFRESH_SECRET`. Configure SSO through the API.
  See [provider setup](SSO_WCA_SETUP.md).
- `main.ts` allows 3 MB JSON bodies for base64 logo uploads.
- `bugfixes.txt`, `features.txt`, `TODO.md` capture in-flight design intent (e.g. the
  ranked/matchmaking redesign folding ghost mode into "Find Race").

## Deployment

- **Web** → Vercel (`vercel.json`: builds shared + web, output `apps/web/.next`).
- **API** → Docker (`apps/api/Dockerfile`, multi-stage) on AWS ECS/RDS provisioned by
  `terraform/`. `CORS_ORIGIN` is comma-separated; applied to both HTTP and the WS adapter.
