# PRD deployment on the UGREEN NAS

PRD (production) runs at **`https://klockr.live`** as its own Docker Compose project `klockr-prd` in the UGREEN NAS **Docker Composer**, on the same NAS as ACC but fully separated from it. The template is [`deploy/prd/compose.yml`](../deploy/prd/compose.yml). Everything in [`DEPLOYMENT_UGREEN_ACC.md`](DEPLOYMENT_UGREEN_ACC.md) applies, with the differences below.

PRD is changed only deliberately, by a person, outside a live show. Claude and CI never deploy PRD.

## ACC versus PRD

|                   | ACC                                   | PRD                                        |
| ----------------- | ------------------------------------- | ------------------------------------------ |
| Composer project  | `klockr-acc`                          | `klockr-prd`                               |
| Host directory    | `/volume1/docker/klockr` (or your ACC path) | `/volume1/docker/klockr-prd`         |
| Public URL        | `https://acc.klockr.live`             | `https://klockr.live`                      |
| Host ports        | web 3100, server 4100                 | web 3200, server 4200                      |
| Images            | `:latest` or a Git SHA                | **always** the Git SHA accepted on ACC     |
| Database password | ACC's own                             | PRD's own (never reused)                   |
| SMTP sender       | `KLOCKR ACC <…>`                      | `KLOCKR <…>`                               |
| Platform Admins   | testers                               | only the people doing production support   |
| Demo Events       | `KLOCKR_DEMOS: 'true'`                | `'false'` until the product owner decides; see "Demo Events" below |
| Search engines    | `KLOCKR_ALLOW_INDEXING: 'false'`      | `'true'`: landing page `/` indexable, product routes never |

Both stacks run the same `backup` service (nightly 03:30, 14 days, Sunday restore test; [`RUNBOOK_BACKUP_RESTORE.md`](RUNBOOK_BACKUP_RESTORE.md)).

## First installation

1. Directories on the NAS:

   ```sh
   mkdir -p /volume1/docker/klockr-prd/db/data
   mkdir -p /volume1/docker/klockr-prd/db/backups
   sudo chown -R 999:999 /volume1/docker/klockr-prd/db/data
   sudo chmod 700 /volume1/docker/klockr-prd/db/data
   ```

   The data directory must belong to the `postgres` user of the image (uid 999). Without this, `db` keeps restarting with `mkdir: cannot create directory '/var/lib/postgresql': Permission denied` (first PRD install, 2026-12-10). Only do this on the empty directory of a new install.

2. Pick the release: the SHA of the latest GitHub Release `prd-…` (created by the `promote` workflow, see [`RUNBOOK_RELEASE.md`](RUNBOOK_RELEASE.md)).
3. Docker → Composer → new project **`klockr-prd`**, path `/volume1/docker/klockr-prd`; paste `deploy/prd/compose.yml`.
4. Replace in the pasted text:
   - `CHANGE_ME_TO_A_LONG_RANDOM_PRD_PASSWORD` in **both** places (`openssl rand -hex 32`; never the ACC password);
   - `ACCEPTED_GIT_SHA` in **all four** image lines (migrate, server, worker, web);
   - the SMTP settings of `worker` (`MAIL_FROM`, `SMTP_*`);
   - `KLOCKR_PLATFORM_ADMINS` of `server` (your address, for setting up the first Owner; remove afterwards);
   - `KLOCKR_SECRET_KEY` of `server`: a new `openssl rand -base64 32`, never the ACC key (store it in your password manager).
5. Deploy. Expected: `db`, `server`, `web`, `worker` and `backup` healthy, `migrate` exited (0).
6. Cloudflare Tunnel: the same three rules as ACC, on hostname **`klockr.live`**, in this order: `^/api/v1/` → `http://<NAS-IP>:4200`, `^/realtime/` → `http://<NAS-IP>:4200`, everything else → `http://<NAS-IP>:3200`.
7. Smoke test (release runbook, "After the deploy").
8. Make a first backup by hand and check it: `docker compose exec backup klockr-backup --restore-test`.
9. Set up an off-NAS copy of `/volume1/docker/klockr-prd/db/backups` with the UGREEN backup app (another disk, NAS or cloud). The `backup` service keeps local copies only.
10. Cloudflare: turn **off** the managed robots.txt for `klockr.live`, so KLOCKR's own `/robots.txt` and `/sitemap.xml` are served (see "Search engines" in the ACC guide). Optionally submit `https://klockr.live/sitemap.xml` in Google Search Console.

## Health checks on the NAS

```sh
curl -s http://127.0.0.1:4200/health/ready   # database + realtime
curl -s http://127.0.0.1:3200/healthz
cd /volume1/docker/klockr-prd && docker compose ps
```

The `/platform` System panel on `https://klockr.live/platform` shows the server, database, worker heartbeat and realtime connections.

## Security notes

- Allow only the Cloudflare Tunnel (`cloudflared`) to reach host ports 3200/4200 (NAS firewall). The server trusts `CF-Connecting-IP` for rate limiting; a LAN client reaching the ports directly could set it itself (security review 2026-12-09).
- PRD secrets (database password, SMTP password) live only in the Composer project on the NAS: never in the repository, a ticket, a chat or a prompt.
- `docker compose down -v` and deleting `/volume1/docker/klockr-prd/db/data` destroy production data. Never do either.

## Demo Events (ADR-0015)

Off by default. To offer demos to customers, after acceptance on ACC:

1. Check that mail works (System panel) and that `KLOCKR_PUBLIC_URL` is `https://klockr.live`: the mail and the QR codes use the public address.
2. Set `KLOCKR_DEMOS: 'true'` on service `server` in the Composer and deploy, outside a live show.
3. Make a demo for yourself in `/platform` → **Demos**, open it in a private window, and withdraw it.
4. The homepage now also offers visitors a demo of their own (step 3). To offer demos to customers only, pause **Self-service demos** in `/platform` → **Settings** right after the deploy.

To stop: set it back to `'false'` and deploy. Demo links and the demo page then stop working; Board and role links that are already open keep working until their demo ends, so withdraw the demos first.
