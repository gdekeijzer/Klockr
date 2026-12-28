# ACC deployment on the UGREEN NAS

ACC (pre-production) runs at **`https://acc.klockr.live`** as one Docker Compose project in the UGREEN NAS **Docker Composer**. The template is [`deploy/acc/compose.yml`](../deploy/acc/compose.yml). PRD (`https://klockr.live`) has its own stack, host directory, ports and credentials and runs the **same images**: [`DEPLOYMENT_UGREEN_PRD.md`](DEPLOYMENT_UGREEN_PRD.md).

```text
Cloudflare (DNS, TLS, WebSockets) ── Cloudflare Tunnel (outside this stack)
                                         │
acc.klockr.live                          │
├── /api/v1/*    → NAS:4100 → server:4000 ┐
├── /realtime/*  → NAS:4100 → server:4000 ├── klockr-acc stack
└── /*           → NAS:3100 → web:3000    ┘     db (no port) · migrate (one-shot) · worker (no port)
```

There is no reverse proxy or gateway container in the stack. The browser only uses same-origin relative URLs (`/api/v1`, `/realtime/`), so it works through the tunnel with no extra runtime configuration.

## Services

| Service   | Image                                     | Host port | Purpose                                                                   |
| --------- | ----------------------------------------- | --------- | ------------------------------------------------------------------------- |
| `db`      | `postgres:18`                             | —         | PostgreSQL 18, data and backups on NAS bind mounts, `pg_isready` health   |
| `migrate` | `ghcr.io/gdekeijzer/klockr-server`        | —         | one-shot `node dist/migrate.js` (Drizzle migrations), then exits 0        |
| `server`  | `ghcr.io/gdekeijzer/klockr-server`        | `4100`    | Fastify API `/api/v1`, Socket.IO `/realtime/`, health `/health`           |
| `worker`  | `ghcr.io/gdekeijzer/klockr-worker`        | —         | background jobs (e-mail, cleanup, housekeeping); healthcheck = heartbeat |
| `backup`  | `postgres:18`                             | —         | nightly verified `pg_dump` to `db/backups`, 14 days (M7)                 |
| `web`     | `ghcr.io/gdekeijzer/klockr-web`           | `3100`    | Next.js (Operator, Master, Boards), health `/healthz`                     |

Start order (enforced by `depends_on`): `db` healthy → `migrate` completed successfully → `server` + `worker` → `server` healthy → `web`. A failed migration leaves server, worker and web in `Created`; nothing is reset or recreated. Only `migrate` runs migrations (`MIGRATE_ON_START=false` on the server).

Networks: `internal` (no outside connectivity) carries all database traffic; `edge` carries the published ports and the web → server fallback. PostgreSQL is never published to the NAS/LAN.

## 1. Prepare directories (once)

```sh
mkdir -p /volume1/docker/klockr/db/data
mkdir -p /volume1/docker/klockr/db/backups
```

Only PostgreSQL has persistent host directories. Web, server and worker have no host mounts; their logs go to stdout/stderr (Docker/UGREEN keeps them).

## 2. Create the stack in UGREEN Docker Composer

1. Open **Docker** → **Composer** (Project).
2. Create a new project, e.g. `klockr-acc`, with path `/volume1/docker/klockr`.
3. Paste the full contents of `deploy/acc/compose.yml`.
4. Replace `CHANGE_ME_TO_A_LONG_RANDOM_PASSWORD` in **both** places (the `x-database-url` line and `POSTGRES_PASSWORD`) with the same long random password. Use letters and digits only, so the URL needs no encoding. Generate one with e.g. `openssl rand -hex 32`.
5. Check `KLOCKR_PUBLIC_URL: https://acc.klockr.live` (server and web) and `COOKIE_SECURE: 'true'`.
6. Optionally pin the images to a Git SHA (see Image versions).
7. Start or deploy the project.

The first start initialises an empty database. `migrate` then applies all migrations and the other services start. In the project view, `db`, `server` and `web` should show **healthy**, `worker` running, and `migrate` exited (0).

The PostgreSQL password is set only when the data directory is first initialised. Changing it later in the Compose file does not change it in the database.

## 3. Cloudflare Tunnel routes (outside this repository)

On the existing tunnel, add three public hostname rules for **`acc.klockr.live`**. **Order matters**: the first matching rule wins.

| # | Hostname          | Path          | Service (origin)          |
| - | ----------------- | ------------- | ------------------------- |
| 1 | `acc.klockr.live` | `^/api/v1/`   | `http://<NAS-IP>:4100`    |
| 2 | `acc.klockr.live` | `^/realtime/` | `http://<NAS-IP>:4100`    |
| 3 | `acc.klockr.live` | _(empty)_     | `http://<NAS-IP>:3100`    |

Notes:

- `/realtime/` carries Socket.IO (HTTP long-polling and WebSocket upgrade). Cloudflare Tunnel forwards WebSockets by default, so no extra option is needed. Keep the trailing slash in the pattern; the client uses `/realtime/`.
- The health endpoints `/health` (server) and `/healthz` (web) are for local checks on the NAS. Only `/healthz` is publicly reachable (rule 3).
- Fallback: if `/api/v1` or `/realtime` ever reach the web container, the web image rewrites them internally to `http://server:4000`. That is the Compose service name, baked in at image build and identical for ACC and PRD. The direct routes above are the intended path.
- For PRD later: the same three rules on `klockr.live`, pointing to the PRD stack's own ports.

## Configuration (inline, no `.env`)

| Variable              | Service(s)               | ACC value                                       | Notes                                                                 |
| --------------------- | ------------------------ | ----------------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`        | migrate, server, worker  | `postgres://klockr:<password>@db:5432/klockr`   | same password as `POSTGRES_PASSWORD`                                  |
| `SERVER_HOST`         | server                   | `0.0.0.0`                                       | image default; listen on all container interfaces                    |
| `SERVER_PORT`         | server                   | `4000`                                          | container port (host 4100)                                            |
| `KLOCKR_PUBLIC_URL`   | server, web              | `https://acc.klockr.live`                       | validated by the server (must be a URL); PRD: `https://klockr.live`   |
| `KLOCKR_ALLOW_INDEXING` | web                   | `false`                                         | search engines: only `true` on PRD (landing page `/` indexable); off = robots.txt disallows everything |
| `KLOCKR_PLATFORM_ADMINS` | server                | your own e-mail address                         | V1.1: bootstrap of the first platform Owner only; remove once one exists |
| `KLOCKR_SECRET_KEY`   | server                   | `openssl rand -base64 32`                       | V1.1: seals staff authenticator secrets; own value per environment, never in Git |
| `KLOCKR_DEMOS`        | server                   | `true`                                          | demo Events (ADR-0015): portal section Demos and demo links; off = none of it exists. PRD: `false` |
| `COOKIE_SECURE`       | server                   | `true`                                          | HTTPS via Cloudflare → Secure credential cookies                      |
| `MIGRATE_ON_START`    | server                   | `false`                                         | migrations only via `migrate`                                         |
| `LOG_LEVEL`           | server, worker           | `info`                                          |                                                                       |
| `MAIL_TRANSPORT`      | worker                   | `smtp`                                          | M6 sign-in e-mail; `log` is for local development only (prints links) |
| `MAIL_FROM`           | worker                   | `KLOCKR ACC <noreply@your-domain>`              | sender address your SMTP server may send as                           |
| `SMTP_HOST` / `SMTP_PORT` | worker               | your SMTP server / `587`                        | own SMTP server (OPEN_QUESTIONS #13)                                  |
| `SMTP_SECURE`         | worker                   | `false` (STARTTLS, required) or `true` (465)    | login links are never sent without TLS                                |
| `SMTP_USER` / `SMTP_PASSWORD` | worker           | credentials of the SMTP account                 | secret: only in the Composer project, never in the repository         |
| `NODE_ENV`            | all app services         | `production`                                    |                                                                       |
| `TZ`                  | all                      | `Europe/Amsterdam`                              | `PGTZ` as well on `db`                                                |
| `KLOCKR_VERSION`      | images                   | Git SHA (set at build)                          | reported by `/health` and `/healthz`                                  |

`KLOCKR_SERVER_URL` is **not** a runtime variable. It is the build-time rewrite target of the web image (`http://server:4000`).

## Image versions

ACC may use `:latest` for quick tests. The reproducible variant, and the only one allowed for PRD, pins the Git SHA built by GitHub Actions:

```text
ghcr.io/gdekeijzer/klockr-web:<git-sha>
ghcr.io/gdekeijzer/klockr-server:<git-sha>     (server and migrate)
ghcr.io/gdekeijzer/klockr-worker:<git-sha>
```

Flow: **build once** (CI on `main`) → deploy those exact images to ACC → test/accept → promote the **same SHA** to PRD. PRD is never rebuilt.

The images are published for `linux/amd64`.

## Update / redeploy

Primary: in UGREEN Composer, pull the newer images and redeploy the project. `migrate` runs again and applies only pending migrations.

CLI alternative (in the project directory):

```sh
cd /volume1/docker/klockr
docker compose pull
docker compose up -d
```

## Status and logs

```sh
docker compose ps
docker compose logs -f
docker compose logs -f server
docker compose logs -f worker
docker compose logs -f web
docker compose logs -f migrate
```

Quick health checks on the NAS:

```sh
curl -s http://127.0.0.1:4100/health
curl -s http://127.0.0.1:4100/health/ready   # includes the database check
curl -s http://127.0.0.1:3100/healthz
```

## Stop

```sh
docker compose down
```

> **Never** run `docker compose down -v` out of habit, and **never** delete `/volume1/docker/klockr/db/data` by hand. That directory **is** the ACC database. A container may be recreated; this directory and the backups may not.

## Backup and restore

Automatic since M7: the `backup` service dumps the database every night at 03:30 into `/volume1/docker/klockr/db/backups`, verifies it, keeps 14 days and runs a restore test on Sundays. Backup by hand, restore and the off-NAS copy: [`RUNBOOK_BACKUP_RESTORE.md`](RUNBOOK_BACKUP_RESTORE.md).

```sh
docker compose exec backup klockr-backup
```

## ACC versus PRD isolation

ACC and PRD never share a PostgreSQL instance or database, persistent storage, credentials or ports. They do share the **images** (same SHA). PRD has its own Compose project `klockr-prd` (`deploy/prd/compose.yml`, ports 3200/4200, `/volume1/docker/klockr-prd`), its own password and `KLOCKR_PUBLIC_URL=https://klockr.live`. Production promotion is always an explicit, manual step ([`RUNBOOK_RELEASE.md`](RUNBOOK_RELEASE.md)).

## Upgrading ACC to M5

No configuration change and no reset: the Compose file is unchanged.

1. Wait for the GitHub Actions run of the M5 commit (images `latest` + the commit SHA).
2. In UGREEN Composer, pull the newer images and redeploy the `klockr-acc` project (or pin the M5 SHA).
3. `migrate` applies `0007_events_rooms_devices` (additive) and exits 0; server, worker and web start afterwards.
4. Existing M4 Shows stay standalone and keep running timers, Boards, owner cookies and share links.
5. New routes are served by the existing Cloudflare rules (`/api/v1/*` and `/realtime/*` → server; `/event/*`, `/device` → web). No new tunnel route is needed.

Rehearsed locally: M4 stack (built from `dac40bc`) with a running timer, then the M5 images on the same storage — migration applied, data intact, the M4 Show could join a new Event.

## Upgrading ACC to M6 (accounts)

One configuration change: the worker sends sign-in e-mail.

1. Wait for the GitHub Actions run of the M6 commit (images `latest` + the commit SHA).
2. In the Composer project, add to service `worker` the variables `MAIL_TRANSPORT=smtp`, `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and attach it to the `edge` network too (outbound SMTP). See `deploy/acc/compose.yml`.
3. Check `KLOCKR_PUBLIC_URL: https://acc.klockr.live` on the server: sign-in links are built from it (never from the request Host). Without it, sign-in answers 503 `not_configured`.
4. Pull and redeploy. `migrate` applies `0008_accounts_claims` (accounts, sessions, magic links, e-mail outbox, ownership columns) and, from slice 6b, `0009_collaboration` (role links, member invitations) from slice 6c `0010_api_credentials` and from slice 6d `0011_platform_support` (impersonation sessions, platform audit trail) — all additive — and exits 0.
5. Existing Shows and Events stay anonymous with their cookies and share links; they can be claimed after signing in.
6. Check: `/login` → e-mail arrives within seconds (`docker compose logs worker` shows `e-mail delivery`), link → Sign in → `/account`.
7. New paths `/login`, `/auth/verify`, `/account`, `/join`, `/invite`, `/show/<id>/people`, `/event/<id>/people`, `/platform` are web routes; `/api/v1/auth/*`, `/api/v1/me`, `/api/v1/role-links/*`, `/api/v1/invitations/*`, `/api/v1/platform/*` are API routes. The existing Cloudflare rules cover them.
8. From slice 6c, integrations (Companion, scripts) call `/api/v1/shows/<id>/state` and `/commands` with `Authorization: Bearer kla_…` and no browser. If Cloudflare bot protection or a challenge rule is active on `/api/v1/*`, exempt requests with an `Authorization` header, or integrations get a challenge page instead of JSON.
9. From slice 6d: set `KLOCKR_PLATFORM_ADMINS` on the server to the e-mail address(es) of KLOCKR platform staff (e.g. your own). Sign in with that address and open `/platform` (also linked from `/account`). Without it the support portal answers 403 for everyone.


## Upgrading ACC to M7

No configuration change for slice 7a (anonymous cleanup).

1. Pull and redeploy. `migrate` applies `0012_lifecycle_cleanup` (additive: `deleted_at` on Shows/Events, `last_active_at` on Events; existing Events start a fresh 7-day grace period) and exits 0.
2. The worker now always connects to the database (it already has `DATABASE_URL`) and runs two jobs every minute: `anonymous-cleanup` and `housekeeping`. It logs only when something was deleted, e.g. `anonymous cleanup {"softDeleted":1,"skipped":0,"purged":0}`.
3. Failed e-mail deliveries are logged as a warning with the transport error (`errors`), never the message body.
4. Check: `/platform` shows the **Anonymous cleanup** panel. Anonymous Shows from before the upgrade are deleted only once they have been expired for 7 days and unused for 7 days; an open Speaker Board or paired Device keeps them alive.

Slice 7b (observability, security review) — no configuration change:

1. Pull and redeploy. `migrate` applies `0013_worker_heartbeat` (additive).
2. The worker image now has a Docker `HEALTHCHECK` (heartbeat file, unhealthy after 3 minutes without a job cycle); the Composer shows it as healthy/unhealthy like server and web.
3. `/platform` shows a **System** panel (database, worker heartbeat, realtime connections, command results).
4. `/health/ready` on the server also reports `realtime`.
5. Recommendation from the security review: allow only the Cloudflare Tunnel to reach host ports 3100/4100 (NAS firewall), because the server trusts `CF-Connecting-IP` for rate limiting.

Slice 7c (backups) — the Compose file gains a service:

1. Copy the new `backup` service from `deploy/acc/compose.yml` into the Composer project (between `db` and `migrate`). Adjust the backups path to your ACC directory (e.g. `/volume1/docker/klockr-acc/db/backups`, the same as the `db` service's `/backups` mount). It reuses the `x-database-url` anchor, so no extra password is needed.
2. Redeploy. `backup` logs `klockr-backup: daily at 03:30, keeping 14 days` and becomes healthy.
3. Test it once: `docker compose exec backup klockr-backup --restore-test` → `restore test ok` and `backup ok`.

## Upgrading ACC to V1.1 slice 11a (platform staff login)

`/platform` now needs a second factor (authenticator app) on top of the account sign-in (ADR-0014).

1. Generate a key once for ACC: `openssl rand -base64 32`. In the Composer, set it as `KLOCKR_SECRET_KEY` of service `server` (copy the new lines from `deploy/acc/compose.yml`). Keep it in your password manager; never commit it, never reuse it for PRD.
2. Keep `KLOCKR_PLATFORM_ADMINS` set to your own address for now (bootstrap).
3. Pull and redeploy. `migrate` applies `0014_platform_staff` (additive: `platform_staff`, `platform_sessions`). The server log line `configuration` shows `platformLogin: "configured"`.
4. Open `/platform`, sign in with your address → **Set up two-factor sign-in** → add the setup key to your authenticator app → enter the code → store the 10 recovery codes → the portal opens with role `owner`.
5. Afterwards remove `KLOCKR_PLATFORM_ADMINS` (set it to `''`) and redeploy; the System panel warns while it is still set.
6. Add colleagues on the **Platform staff** panel (role Support, Admin or Owner); they set up their authenticator on their first visit.
7. Break-glass (every Owner lost their authenticator and recovery codes): `docker compose exec server node dist/platform-cli.js reset-2fa <email>`; that person sets up two-factor sign-in again at `/platform`. Recorded in the audit trail as `system:cli`.


## Upgrading ACC to V1.1 slice 11b (accounts in the portal)

No configuration change.

1. Pull and redeploy. `migrate` applies `0015_account_admin` (additive: `blocked_at`/`blocked_reason` on accounts, `account_email_changes`, an audit index).
2. Check: `/platform` now has a navigation rail; **Accounts** lists accounts (filters All/Blocked/Staff) and opens an account page with Sign out everywhere, Block/Unblock and Change e-mail.
3. The address-change link goes to `/account/email#token=…` on `KLOCKR_PUBLIC_URL`; no tunnel change is needed (a normal web route).

## Upgrading ACC to V1.1 slice 11c (Shows/Events, access, account deletion)

No configuration change.

1. Pull and redeploy. `migrate` applies `0016_scope_admin` (adds `deleted_at`/`deletion` to accounts; drops the anonymous-only check on soft-deleted Shows/Events — existing rows all satisfy the new rule).
2. Check: the rail has **Shows & Events** and **Access**; a Show page shows owners and live impact; **Lifecycle** lists deleted accounts.
3. The worker now also purges accounts deleted more than 30 days ago (same job as the anonymous cleanup).

## Upgrading ACC to V1.1 slice 11d (abuse signals, audit search)

No configuration change.

1. Pull and redeploy. `migrate` applies `0017_abuse_audit` (two new tables, five indexes on the audit tables; on a large audit trail the index build takes a moment).
2. Check: the rail has **Abuse**; the **Audit** page searches and exports CSV; a Quick Timer created from a browser shows up as one count under today's busiest clients.
3. The worker runs a new job `signal-retention` (visible in System → worker cycle).

## Upgrading ACC to V1.1 slice 11e (System, Settings)

No new environment variable, but the **backup service's script changed** in `deploy/acc/compose.yml`: it now writes each result to `backup_status`.

1. Copy the new `backup` service block (or the whole file) from `deploy/acc/compose.yml` into the UGREEN Docker Composer project, then pull and redeploy. `migrate` applies `0018_system_settings` (two new tables, one column on `worker_heartbeats`).
2. Run a backup with restore test once so the page has data: `docker compose exec backup klockr-backup --restore-test`.
3. Check: **System** shows the daily backup and the restore test as OK, plus the e-mail outbox; **Settings** shows the maintenance banner and anonymous creation (Open). Setting a banner shows it at the top of an Operator view after a reload; remove it again.
4. If System shows "mail not sent": the worker's `MAIL_TRANSPORT` is not `smtp` while ACC runs on HTTPS.

## Upgrading ACC to V1.1 slice 11f (MVP details, security review)

No configuration change.

1. Pull and redeploy. `migrate` applies `0019_staff_code_lock` (two columns on `platform_staff`).
2. Check: in Master, a planned start earlier than the item before it shows `+1`; a new Event's start/end fields name the Event timezone; changing a Setting asks for an authenticator code when the last one is older than 10 minutes.

## Search engines (robots.txt, sitemap)

The web container serves its own `/robots.txt` and `/sitemap.xml`. With `KLOCKR_ALLOW_INDEXING: 'false'` (ACC) robots.txt disallows everything and the landing page is `noindex`. Product routes (`/show`, `/b`, `/event`, `/platform`, sign-in, …) are always `noindex` (`X-Robots-Tag` header and meta tag), on every environment. In Cloudflare, turn **off** "Manage your robots.txt" (AI Crawl Control / Security → Bots) for the hostname, otherwise Cloudflare answers `/robots.txt` itself.

## Demo Events (ADR-0015)

1. Add `KLOCKR_DEMOS: 'true'` to service `server` and deploy; `migrate` applies `0020_demos`.
2. Sign in to `/platform` as Admin or Owner, open **Demos**, enter a customer name and choose **Create and copy link**. The link is shown only once and works for 14 days.
3. Open the link in another browser (or a private window) and choose **Open the demo**. The demo day is planned around that moment.
4. Step 2 (migration `0021_demo_customer`): fill in an e-mail address to mail the link; try **New link…**, **Extend** and **Withdraw…** in the list.
5. Step 3 (migration `0022_self_service_demos`): on the homepage choose **Step into a running demo**. Then pause **Self-service demos** in `/platform` → **Settings** and reload the homepage: the line is gone.
6. Step 4 (migration `0023_demo_language`): make an English demo in the portal; on the demo page open the timeline of all rooms and start an own Event.
