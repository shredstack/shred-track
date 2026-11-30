# Context for Claude

@AGENTS.md

## End-of-Session Wrap-up

After completing a session of coding work (a feature, fix, or refactor is done), **always** finish by giving Sarah a ready-to-use commit message and PR title + description for the changes. Don't wait to be asked, and don't commit or push unless she says so.

- Base them on the actual diff (`git diff main --stat` and the relevant hunks), not on memory of the conversation.
- Provide: (1) a PR title, (2) a PR description, and (3) a commit message. If the branch has several logical changes, suggest how to split the commits.
- PR description structure: **Why**, **What changed** (grouped by area: database, app code, scripts, docs), **Before merging / deploying** (only when there are risks: destructive migrations, backups, env/config changes, deploy ordering), and a **Testing** checklist.
- Only state what was actually verified. Don't claim tests or migrations passed unless you ran them; phrase the Testing section as a checklist.
- **Copy/paste-friendly formatting:** never nest code fences inside a fenced block (it breaks the rendering when pasted into GitHub). Write the description to a file in the scratchpad directory, copy it to the clipboard with `pbcopy`, and give the full file path. Use indented code blocks inside the description instead of triple-backtick fences.

## Architecture Notes

ShredTrack is a mobile-first web application for HYROX and CrossFit athletes to track workouts, log scores with granular scaling detail, follow periodized training plans, and compete with community members.

### Tech Stack

- **Next.js 16** (App Router) with TypeScript
- **React 19** with Server Components
- **Drizzle ORM** with PostgreSQL (via Supabase locally and in production)
- **Supabase Auth** (email/password + Google OAuth)
- **TanStack React Query** for client-side data fetching
- **Tailwind CSS 4** + **shadcn/ui** for styling
- **Resend** for transactional email (activation, invites)
- **Capacitor** for planned iOS/Android native wrapper

Production URL: https://shredtrack.shredstack.net (hosted on Vercel).

For support, customers should email shredstacksarah@gmail.com.

## App Development Best Practices

### Important Coding Guidelines

1. **Separation of concerns** - Each module handles one thing. API routes handle auth + validation, lib/ handles business logic, components handle UI.
2. **Testability** - Modules should be written so that we can test individual stages/components in isolation.
3. **Maintainability** - Code that's easier to iterate on without risking other components.
4. **Readability** - Clear code organization for future development.

### Reusable Components

When adding features that appear in multiple places, create a shared component in `src/components/shared/` or the relevant domain folder (`crossfit/`, `hyrox/`) rather than duplicating code. Use the controlled component pattern where the parent manages state and passes `value`/`onChange` props.

Before writing new UI code, check if similar functionality already exists that could be extracted into a reusable component.

**Key shared components to use (do NOT re-implement these):**

- **`DivisionPicker`** (`src/components/shared/division-picker.tsx`) — For selecting a HYROX division. Supports `genderFilter`, `allowedKeys` (renders inline pills for ≤6 keys, dropdown with search for more), and category accordion grouping. Use this everywhere a division needs to be selected.

- **`UnitToggle`** (`src/components/shared/unit-toggle.tsx`) — Compact Kg/Lbs toggle that reads/writes the global unit preference. Place this wherever weights are displayed so users can switch units.

- **`useUnits`** hook (`src/hooks/useUnits.ts`) — Global unit preference (metric/mixed) backed by localStorage. Returns `{ mode, isMixed, toggle, setMode }`. Use `isMixed` to decide whether to convert weights. **Never** create local `useMixed` state — always use this hook so the preference stays in sync across the app.

- **`convertWeightLabel()`** (`src/lib/hyrox-data.ts`) — Converts weight labels preserving multiplier prefixes (e.g., `"2×16 kg"` → `"2 × 35 lbs"`). Always use this instead of raw `kgToLbs()` for display strings.

- **`formatStationPace()`** (`src/lib/hyrox-data.ts`) — Returns a meaningful pace string for a station (e.g., `/500m` for SkiErg/Rowing, `s/rep` for Wall Balls, `null` for stations where pace doesn't add value like Sled Push).

- **`SplitCard`** (`src/components/hyrox/split-card.tsx`) — Card for displaying a single race split with segment name, time, cumulative, and meaningful pace. Use instead of table rows for mobile-friendly split display.

### Units & Weight Display

- Weights display in **metric (kg)** by default. Users toggle to **mixed (lbs)** via `UnitToggle`.
- "Mixed" means kg → lbs but distances stay in meters (HYROX uses meters natively).
- Always show the unit suffix (e.g., "102 kg" not just "102").
- For equipment with multipliers (e.g., Farmers Carry kettlebells), always show the per-unit weight: "2 × 16 kg" not "32 kg".
- When mixed mode is on, show both: "2×16 kg / 2 × 35 lbs".

### Drizzle ORM Usage

All database access goes through Drizzle ORM. Never write raw SQL in API routes or lib files - use Drizzle's query builder.

**Key files:**
- `src/db/schema.ts` - All table definitions (single source of truth for the database schema)
- `src/db/index.ts` - Drizzle client factory (singleton Postgres connection)

**Query patterns:**
```typescript
import { db } from "@/db";
import { workouts, scores } from "@/db/schema";
import { eq, and, desc } from "drizzle-orm";

// Select
const results = await db
  .select()
  .from(workouts)
  .where(eq(workouts.userId, userId))
  .orderBy(desc(workouts.createdAt));

// Insert
const [newWorkout] = await db
  .insert(workouts)
  .values({ title, userId, workoutType })
  .returning();

// Update
await db
  .update(workouts)
  .set({ title: newTitle })
  .where(eq(workouts.id, workoutId));

// Delete
await db
  .delete(workouts)
  .where(and(eq(workouts.id, workoutId), eq(workouts.userId, userId)));
```

**Guidelines:**
- Always scope queries by `userId` for user-owned data (security)
- Use `.returning()` on inserts/updates when you need the result
- Use transactions (`db.transaction()`) when multiple writes must succeed or fail together
- Add new tables to `src/db/schema.ts`, never create separate schema files

### React Query for Data Fetching

We use TanStack Query (React Query) for all client-side data fetching to ensure the UI stays up-to-date after user actions. **Never use manual `fetch` + `useState` patterns** for data that needs to stay synchronized.

**Creating query hooks:**
```typescript
import { useQuery } from '@tanstack/react-query';

export function useWorkouts() {
  return useQuery({
    queryKey: ['workouts'],
    queryFn: async () => {
      const response = await fetch('/api/workouts');
      if (!response.ok) throw new Error('Failed to fetch');
      return response.json();
    },
  });
}
```

**Creating mutation hooks with cache invalidation:**
```typescript
import { useMutation, useQueryClient } from '@tanstack/react-query';

export function useCreateWorkout() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data) => {
      const response = await fetch('/api/workouts', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error('Failed to create');
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workouts'] });
    },
  });
}
```

**Guidelines:**
- Mutations should invalidate related queries in `onSuccess` to keep UI in sync
- Use optimistic updates for instant feedback on user actions where appropriate
- Use the `enabled` option to conditionally fetch - don't fetch data the user hasn't requested yet

### API Route Patterns

All API routes live in `src/app/api/` and follow a consistent pattern:

1. **Authenticate first** - Every route calls `getSessionUser()` and returns 401 if no user
2. **Validate input** - Check required fields, return 400 with descriptive message for invalid input
3. **Use Drizzle for queries** - Never raw SQL
4. **Return consistent shapes** - Always return JSON, use appropriate HTTP status codes
5. **Scope by user** - All queries for user-owned data must filter by `userId`

```typescript
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session";
import { db } from "@/db";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const results = await db.select().from(table).where(eq(table.userId, user.id));
  return NextResponse.json(results);
}
```

### UI Performance

Fast load times are critical for a mobile-first app. Follow these principles:

**Data fetching:**
- When a page provides server-rendered initial data, pass it to React Query via `setQueryData` and set `refetchOnMount: false` for that initial load.
- Never use manual `fetch()` + `useState` for data that should be cached across interactions.
- Use the `enabled` option to conditionally fetch.

**Memoization:**
- Wrap derived/computed values with `useMemo` when they involve filtering, mapping, or combining arrays.
- Wrap callback handlers passed to child components with `useCallback` so `React.memo` on those children is effective.
- Use `React.memo` on list-item components and repeated sections to prevent unnecessary re-renders.

**Avoid common pitfalls:**
- Don't rebuild the same array in multiple places during render.
- Don't pass inline arrow functions as props to memoized children.
- Keep large components from holding too many `useState` calls.

### Hydration Safety (SSR/Client Mismatch)

Next.js server-renders HTML before React hydrates on the client. Avoid these common causes of hydration errors:

- **`toLocaleString()` without an explicit locale** - Always pass a locale, e.g., `value.toLocaleString('en-US')`.
- **`Date.now()` / `new Date()` in render** - Read current time in a `useEffect` and store in state.
- **`Math.random()` in render** - Use a stable seed or move to `useEffect`.
- **`typeof window !== 'undefined'` branches in render** - Use `useEffect` for client-only logic or `suppressHydrationWarning`.

### Error Handling

- API routes should catch errors and return appropriate status codes (400, 401, 404, 500)
- Client components should handle loading, error, and empty states
- Use try/catch around database operations and external API calls
- Log errors server-side for debugging but return user-friendly messages to the client
- Never expose internal error details (stack traces, query strings) to the client

### Security

- Always authenticate users via `getSessionUser()` before any data access
- Scope all database queries by `userId` for user-owned data
- Validate and sanitize all user input in API routes
- Use parameterized queries (Drizzle handles this automatically)
- Never trust client-side data for authorization decisions
- Community operations must verify membership before allowing access

## Database Migrations

All database migrations live in `supabase/migrations/`. New migrations should be generated using:
```bash
supabase migration new <description>
```
This creates a file in the migrations directory which can then be filled out with the SQL.

To apply migrations locally:
```bash
supabase migration up
```

**Never push migrations to production directly!** Don't use the `--linked` flag. Never run:
```bash
supabase db push --linked
```

Production migrations are deployed via the GitHub Actions workflow (`deploy_database_migrations.yml`).

### Migration Safety Checklist

Before writing a migration:
- Will it preserve existing data? Avoid `DROP`, `DELETE`, or `TRUNCATE` on tables with data.
- Can it be reversed if something goes wrong?
- Will it lock tables? How long might it take on production data?
- Are RLS policies correctly configured for new tables?
- Are appropriate indexes added for columns used in WHERE clauses or JOINs?
- Do new NOT NULL columns have sensible defaults or a data backfill step?

### HYROX Public Race Data (size budget)

Prod runs on the Supabase free tier (500 MB). Scraped HYROX race data is **local-only**: `hyrox_public_results` / `hyrox_public_splits` are empty in prod. App code must read only the derived tables (`hyrox_public_division_aggregates`, `hyrox_public_event_cohort_aggregates`, `hyrox_public_finish_quantiles`, `hyrox_public_events`, `hyrox_predictor_models`). If a feature needs a new view of the public data, add a derived table to `refresh_hyrox_public_insights()` and `scripts/publish_insights.py` rather than querying raw rows. See `scripts/README.md`.

## Database Seeds

**Default: a new seed belongs in `src/db/seeds/`.** Only fall back to `src/db/` (root) if the seed genuinely can't be made idempotent. Production never picks up anything outside `src/db/seeds/`, so a root-only seed that's useful in production is a bug — expect a PR comment asking to move it.

Seeds live in one of two places — the location determines whether they auto-deploy to production:

- **`src/db/seeds/`** — auto-deployed to production by the `deploy_database_migrations.yml` workflow on merge to `main`. Every file here **must be idempotent** and must export a `run()` function. The runner (`src/db/seeds/run-all.ts`) discovers every `.ts` file in this directory and awaits each `run()` in sequence.
- **`src/db/` (root)** — local-dev / one-shot seeds (e.g. `seed.ts`). Not touched by CI. Only use this location for seeds that can't safely be re-run against an already-seeded database.

**Rules for `src/db/seeds/` files:**
- Idempotent by a stable key (delete+rebuild inside a transaction, or `onConflictDoUpdate`). Plain `insert()` without a conflict strategy will break on the second deploy.
- Export a `run()` function so the runner can await it. Keep a self-invoke block (`if (process.argv[1] === fileURLToPath(import.meta.url)) run()...`) so direct invocation via `npx tsx src/db/seeds/<name>.ts` still works.
- Wrap each logical entity's delete+rebuild in `db.transaction()` so readers never see a window where the entity is missing.
- Import the schema via `../schema` (not `./schema`) since the file lives one level deeper than the root seeds.
- The workflow also triggers on changes to any library the seed imports from (e.g. `src/lib/hyrox-generic-plans/**`). When adding a seed that reads from a new lib, update the `paths` filter in `.github/workflows/deploy_database_migrations.yml`.

## Local iOS Testing via ngrok

To run the iOS shell against your local Next.js dev server, set a single env var in `.env.local`:

```
NEXT_PUBLIC_NGROK_DOMAIN=<your-domain>.ngrok-free.dev
```

Its **presence** is the toggle; its **value** is the ngrok hostname used everywhere (Capacitor `server.url`, Next.js `allowedDevOrigins`, and the browser Supabase client's base URL). Comment it out to switch back to production mode. Because `.env.local` is gitignored, there is no per-session source file to revert before merging.

Then start the tunnel and dev server:

```bash
ngrok http 3000 --url=https://<your-domain>.ngrok-free.dev
npx cap sync ios
npm run dev
```

Force-quit and relaunch the iOS app from the home screen to clear the WKWebView JS cache.

See `claude_code_instructions/native_app/ios_local_dev_flag_spec.md` for the full design.

### Email confirmation gotcha

Local Supabase signups send a confirmation email to **Mailpit** (`http://127.0.0.1:54354` on the Mac), which the phone cannot reach. Options:

1. Set `enable_confirmations = false` under `[auth]` in `supabase/config.toml`, then `supabase stop && supabase start`. Easiest for iterating on auth flows.
2. View the email in Mailpit on the Mac, then AirDrop or paste the confirmation link to the phone.
3. Skip signup entirely and log in with an existing local account (or seed one).

### Known limitations

These are not bugs in your setup — they are inherent constraints of the tooling:

- **Google OAuth does not work via ngrok.** The Supabase + Google Cloud OAuth clients are configured for the production redirect URL only. Use email/password or Apple Sign-In for local iOS testing.
- **Supabase Realtime (WebSocket subscriptions) does not work via ngrok.** Next.js rewrites are HTTP-only. Basic auth + REST queries are unaffected.
- **Mailpit signup confirmation emails are not reachable from the iPhone** (Mailpit listens on `127.0.0.1:54354`). See the email confirmation gotcha above.
- **You must run `npx cap sync ios` after toggling the flag.** Capacitor bakes `server.url` into the iOS bundle at sync time, not runtime.
- **You must force-quit + relaunch the iOS app after each sync.** WKWebView caches JS aggressively; a normal Cmd+R from Xcode does not always evict it.
- **You must restart `next dev` after toggling the flag.** `NEXT_PUBLIC_*` is inlined into the client bundle at build time.
- **Stale cookies between modes can cause confusing auth states.** The `sb-shredtrack` cookie is set against whichever host you last authenticated on (`localhost` vs ngrok domain). After switching modes, clear site data or use a fresh browser/device.
