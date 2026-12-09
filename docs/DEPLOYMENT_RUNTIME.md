# Deployment and runtime environments

**Status: Accepted baseline.**

## Environment flow

```text
DEV / TST
   -> CI build/test
   -> immutable application images
   -> ACC
   -> acceptance + smoke/realtime/migration checks
   -> manual promotion of the same images
   -> PRD
```

## DEV / TST

Development is optimized for Claude Code and local iteration.

Recommended workflow:

- run `apps/web`, `apps/server` and `apps/worker` directly via pnpm/Turborepo during development;
- run local PostgreSQL (and optional mail catcher) with Docker Compose;
- use deterministic test clocks and seeded fixtures;
- run lint/typecheck/unit/integration/E2E before promotion.

Dockerizing Next.js locally is optional, not a development requirement.

## ACC

ACC is a separate Docker Compose project on the UGREEN NAS (Docker Composer), reachable at **`https://acc.klockr.live`**. Runbook and template: `docs/DEPLOYMENT_UGREEN_ACC.md`, `deploy/acc/compose.yml`.

Expected services:

```text
klockr-acc
  db        PostgreSQL 18 (no host port)
  migrate   one-shot migrations (server image)
  server    host 4100 -> 4000
  worker    no port
  web       host 3100 -> 3000
```

It has its own:

- inline configuration and password in the Compose project (no `.env`);
- hostname `acc.klockr.live`;
- Compose project name;
- PostgreSQL bind mounts `/volume1/docker/klockr/db/{data,backups}`;
- backup target;
- logs (stdout/stderr, kept by Docker);
- migrations.

ACC is where deploy, migration, realtime, reconnect and acceptance smoke tests are performed against the actual container topology.

## PRD

PRD is another independent Docker Compose project:

```text
klockr-prd
  web
  server
  worker
  postgres
```

PRD has completely separate secrets, database volume and hostname. The PRD hostname is the canonical public domain **`klockr.live`** (`https://klockr.live/`, with `/api/v1` and `/realtime/` routed by the Cloudflare Tunnel to the server).

## Public URL configuration

Images are identical on ACC and PRD, so nothing environment-specific is baked in:

| Variable | ACC | PRD | Local |
| --- | --- | --- | --- |
| `KLOCKR_PUBLIC_URL` (absolute links without a request origin, e.g. future e-mails) | `https://acc.klockr.live` | `https://klockr.live` | `http://localhost:3000` |
| `COOKIE_SECURE` | `true` | `true` | `false` |

The web app itself uses relative routes and the request origin; `klockr.live` is never hardcoded in runtime code. `KLOCKR_SERVER_URL` is not a runtime variable: Next.js bakes rewrite destinations into the build, so the web image is built once with the Docker-internal fallback `http://server:4000` (the Compose service name in every environment).

Deployment to PRD requires an explicit promotion action. Claude Code must not silently deploy production as a side effect of implementation.

## Build once, promote exact artifacts

A release build produces immutable web/server/worker images tagged by a stable release identifier and preferably addressable by digest: `ghcr.io/gdekeijzer/klockr-{web,server,worker}:<git-sha>` (plus `latest`), published by GitHub Actions on `main` (`docs/CI_CD_RELEASE.md`).

ACC tests those images. PRD uses the exact same image digests/tags. Do not rebuild between ACC acceptance and PRD promotion.

## Database

PostgreSQL runs as a service inside each ACC/PRD Compose project.

Required operational properties:

- persistent storage (ACC: NAS bind mount `/volume1/docker/klockr/db/data` on `/var/lib/postgresql`, the PostgreSQL 18 layout);
- backups stored outside the database volume;
- scheduled backup verification;
- documented restore procedure;
- migration history in source control;
- pre-deploy migration compatibility review;
- stable NTP/system time on the host.

A database container may be recreated; the data volume/backups are not disposable.

## Public routing (Cloudflare Tunnel)

There is no reverse proxy or gateway container in the KLOCKR stacks. A Cloudflare Tunnel outside the stacks provides DNS, TLS, WebSockets and routing to the local host ports, with path rules per hostname (first match wins):

1. `^/api/v1/` → server host port;
2. `^/realtime/` → server host port (Socket.IO polling + WebSocket);
3. everything else → web host port.

ACC: `acc.klockr.live` → NAS 4100 / 4100 / 3100 (`docs/DEPLOYMENT_UGREEN_ACC.md`). PRD: the same rules on `klockr.live` → NAS 4200 / 4200 / 3200 (`docs/DEPLOYMENT_UGREEN_PRD.md`).

## Redis

No Redis in V1 by default. One authoritative realtime server instance runs per environment. Introduce shared pub/sub only after a measured requirement.

## Worker

Background worker is a separate service/container so cleanup, mail and housekeeping cannot block the live server path.

## Release safety

Before PRD promotion:

1. CI green;
2. images built and immutable;
3. ACC deployed successfully;
4. migrations applied successfully on ACC;
5. smoke tests pass;
6. Quick Timer/operator/Board realtime flow passes;
7. reconnect test passes;
8. acceptance confirmed;
9. same image versions promoted to PRD;
10. PRD smoke/health checks run after deployment.

For later mature production, consider a deployment guard that reports active live Shows before restart. Do not invent automatic forced restarts during a live production.

## Implemented in M7

- PRD Compose project `klockr-prd` on the same UGREEN NAS (`deploy/prd/compose.yml`, `docs/DEPLOYMENT_UGREEN_PRD.md`): ports 3200/4200, `/volume1/docker/klockr-prd`, own password, images pinned to the accepted Git SHA.
- `backup` service in ACC and PRD: nightly verified dump, 14 days, Sunday restore test, unhealthy after 26 hours without a successful backup (`docs/RUNBOOK_BACKUP_RESTORE.md`).
- Health: server `/health/ready` checks database and realtime; worker image `HEALTHCHECK` on its job heartbeat; `/platform` System panel.
- Promotion without rebuild: `promote` workflow + manual PRD deploy (`docs/RUNBOOK_RELEASE.md`).
