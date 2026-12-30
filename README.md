# Plus2

Race other cubers on a virtual 3×3 with a keyboard or touchscreen.

## Playing a race

1. **Try three turns** on the homepage. Guests can race a practice bot or start a warm-up in Free practice. Practice results stay in the current page and never change your rating.
2. **Find a race** on Play after signing in. The server looks for a live player for 12 seconds, then looks for a ghost, a recording of another player's solves. If neither is available, race the practice bot immediately, search again or record five solves for other players.
3. **Inspect and solve.** Live and recorded opponents get the same scramble as you. Rotate the cube during inspection. A face turn or the end of the 15-second countdown starts the timer. A solved cube stops it automatically. Giving up records a DNF for that round.
4. **Play again.** A live race goes to the first player with three round wins. Draws give neither player a point. Both players must accept a rematch. You can also find someone new or watch the replay. A ghost race uses every scramble in the recording and can end in a draw.

| Route | What you can do |
| --- | --- |
| `/zen?lesson=1` | Learn the controls without signing in |
| `/zen/race` | Race the bot on four-turn scrambles, choose a pace and toggle hints |
| `/zen` | Practice full scrambles, review attempts and track session averages |
| `/dashboard` | Start a ranked race and see recent results |
| `/challenge` | Invite an online player or share a code for a ranked race |
| `/solo` | Record five unrated solves for others to race |
| `/match/<id>/replay` | Step through both players' turns or change playback speed |
| `/settings` | Edit keys, cube appearance and linked accounts |

## Tech Stack

- Next.js 14, React 18, Tailwind CSS and Zustand
- NestJS, TypeORM and Socket.IO
- PostgreSQL or SQLite
- Vendored csTimer renderer with a custom canvas view. See [the upstream notice](apps/web/public/cstimer/NOTICE).

## Quick Start

### Prerequisites

Use Node.js 22 and npm. Docker Compose is optional for local PostgreSQL.

### Install and configure

```bash
npm ci
cp -n apps/api/.env.example apps/api/.env
cp -n apps/web/.env.local.example apps/web/.env.local
npm run build -w @plus2/shared
```

The copy commands preserve existing environment files. Set `JWT_SECRET` and `JWT_REFRESH_SECRET` to different private values in `apps/api/.env`. Use a local API for development. Never commit credentials.

Choose one local database before starting the API.

- **PostgreSQL** matches the example configuration. Start it with `docker compose up -d postgres`. Leave `DB_TYPE=postgres` in `apps/api/.env`.
- **SQLite** needs no server. Set `DB_TYPE=sqlite` and `DB_DATABASE=plus2.db` in `apps/api/.env`. Without an environment file the API defaults to SQLite.

Both drivers run migrations at startup. Switching databases does not transfer accounts. To run the migrations manually use `npm run db:migrate`. The optional `npm run db:seed` restores missing puzzle statistics and key profiles on local accounts. It creates no sign-in credentials.

### Start the app

```bash
npm run dev
```

Open [the web app](http://localhost:3000). The [API health check](http://localhost:3001/health) should report `ok`. The web development server offers local email registration and login on a loopback API. Google and WCA require the provider configuration in [the sign-in guide](SSO_WCA_SETUP.md).

### Verification

From the repository root, run

```bash
npm run lint
npm test
npm run build
```

The default test suite uses temporary SQLite databases. To repeat it on a local PostgreSQL instance, start the Compose database and run `PLUS2_TEST_POSTGRES=1 npm test`. It creates one randomly named database per data test and drops it on completion. The test role needs permission to create databases. For a different local installation, use `PLUS2_TEST_PGHOST`, `PLUS2_TEST_PGPORT`, `PLUS2_TEST_PGUSER` and `PLUS2_TEST_PGPASSWORD`. The suite ignores the application database name and credentials.

Test the actual gameplay in Chromium with

```bash
npx playwright install chromium
npm run test:play
```

With Chrome already installed, use `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome npm run test:play`. The suite starts local servers on ephemeral ports and builds a disposable copy of the web app. It covers the guest lesson and practice race, live opponents in two browser contexts, a reload, rematch, cancellation, replay, recording and a draw against a ghost.

### Upgrade checks

Back up data before applying migrations. Check case-insensitive username collisions and duplicate reports by the same reporter for the same match or ghost session. The account migration stops if these require manual review. It keeps the newest active key profile when more than one is active and preserves every profile's bindings.

The upgrade also recalculates global ratings using only puzzle sizes with games played. It preserves the per-puzzle ratings and corrects league labels. Old ghost results contribute to profile and leaderboard times on read.

Release the API, shared package and web changes together. Searches, rematches and recording recovery require the updated server. A Vercel preview builds only the web client. Check the public API and socket URLs at build time, CORS and sign-in return URLs for the target deployment. See [AWS deployment and rollback checks](terraform/README.md).

## Project Structure

```
plus2/
├── apps/
│   ├── api/                 # NestJS backend
│   │   ├── src/
│   │   │   ├── auth/        # Authentication (JWT)
│   │   │   ├── users/       # User profiles & stats
│   │   │   ├── keybindings/ # Keybinding profiles
│   │   │   ├── matchmaking/ # Queue & WebSocket gateway
│   │   │   ├── matches/     # Match & solve management
│   │   │   └── leaderboard/ # Rankings
│   │   └── .env.example
│   └── web/                 # Next.js frontend
│       ├── src/
│       │   ├── app/         # Pages (App Router)
│       │   ├── components/  # React components
│       │   ├── hooks/       # Custom hooks
│       │   ├── lib/         # API client
│       │   └── stores/      # Zustand stores
│       └── .env.local.example
├── packages/
│   └── shared/              # Shared types & utilities
├── docker-compose.yml       # Database services
└── package.json             # Workspace root
```

## API Endpoints

### REST API

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/auth/providers | Available sign-in methods |
| POST | /api/auth/register | Create account |
| POST | /api/auth/login | Login |
| POST | /api/auth/refresh | Refresh token |
| GET | /api/users/me | Get current user |
| PATCH | /api/users/me | Update username |
| GET | /api/keybindings | Get keybinding profiles |
| GET | /api/keybindings/active | Get active profile |
| PATCH | /api/keybindings/:id | Update profile |
| POST | /api/keybindings/:id/activate | Set active profile |
| GET | /api/leaderboard | Global leaderboard |
| GET | /api/leaderboard/:puzzle | Puzzle leaderboard |
| GET | /api/users/profile/:username | Public profile by username |
| GET | /api/users/:id/matches | Public match history |
| GET | /api/users/:id/mmr-history | Settled live and recorded race ratings |
| GET | /api/users/:id/solve-history | Completed solves for the progress chart |
| GET | /api/matches | Current player’s match history |
| GET | /api/matches/:id | Match details |

### WebSocket events

The `/game` namespace serves the live game, challenges, chat, recordings and ghost races. The shared [event types and constants](packages/shared/src/index.ts) and [gateway](apps/api/src/matchmaking/matchmaking.gateway.ts) define the protocol.

- `queue_join` and `queue_leave` use a per-search ID. `queue_fallback` belongs to the same search.
- `match_found` and `round_start` lead to turns and `solve_complete`. `match_rejoin` restores state for the current player.
- `solve_result` updates the score. `match_end` carries the final rating change. `rematch` records one player's vote.
- `solo_next` and `ghost_race_skip` advance a finished round. `recording_resume` reattaches a dropped recording socket during its grace period.

## Elo rating system

Players begin at 1,000 MMR in Silver. The global rating is the highest rating among puzzle sizes actually played. Ghost races use half the normal K factor and affect only the racer. The opponent rating is the recording owner's rating at the time of recording.

```
Rating Change = K × (Actual - Expected)

Expected Score = 1 / (1 + 10^((OpponentRating - YourRating) / 400))

K-Factor:
- Provisional (< 10 games): 64
- Bronze-Gold (< 1500): 32
- Platinum-Diamond (< 2100): 24
- Master+ (≥ 2100): 16

League Thresholds:
- Bronze: 0-899
- Silver: 900-1199
- Gold: 1200-1499
- Platinum: 1500-1799
- Diamond: 1800-2099
- Master: 2100-2399
- Grandmaster: 2400+
```

## Turn controls

| Face | Clockwise | Counterclockwise | Half turn |
| --- | --- | --- | --- |
| Right | i | k | 8 |
| Left | d | e | 3 |
| Up | j | f | 7 |
| Down | s | l | 2 |
| Front | h | g | 6 |
| Back | w | o | 9 |

Hold Shift on a letter for a wide turn. Open **Rotate & slice** or **Wide** on the touch pad for additional moves. The key hints follow the active profile. See `DEFAULT_KEYBINDINGS` in the [shared package](packages/shared/src/index.ts) for all defaults.

During replay, use the arrow keys to step or Space to play and pause. In free practice, Space begins a solve or checks the current attempt. Press Escape to cancel an active practice solve.

## License

MIT
