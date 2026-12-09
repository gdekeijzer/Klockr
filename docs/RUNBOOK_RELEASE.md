# Release runbook — ACC to PRD

Build once, accept on ACC, promote the **same images** to PRD. PRD is never rebuilt and never deployed automatically: each PRD change is a deliberate, manual step by a person, outside a live show. Environment details: [`DEPLOYMENT_UGREEN_ACC.md`](DEPLOYMENT_UGREEN_ACC.md), [`DEPLOYMENT_UGREEN_PRD.md`](DEPLOYMENT_UGREEN_PRD.md). Backups: [`RUNBOOK_BACKUP_RESTORE.md`](RUNBOOK_BACKUP_RESTORE.md).

## 1. Release candidate (CI)

1. Push to `main`. The `ci` workflow runs every check (format, lint, types, unit, migrations + integration, build, Playwright E2E) and only then publishes `ghcr.io/gdekeijzer/klockr-{web,server,worker}` tagged `latest` and the full Git SHA.
2. The candidate is that **full Git SHA** (`git rev-parse HEAD` or the Actions run).

## 2. ACC acceptance

1. In the `klockr-acc` Composer project: pin the three image names (four lines incl. `migrate`) to the candidate SHA, or pull `latest` right after that SHA was published, and redeploy.
2. Check: `migrate` exited (0); `db`, `server`, `web`, `worker`, `backup` healthy; `curl -s http://127.0.0.1:4100/health` reports the candidate SHA as `version`.
3. Smoke test on `https://acc.klockr.live`:
   - create a Quick Timer, open the Speaker Board link in a second browser/device, start/pause/stop: the Board follows;
   - disconnect the Board device from the network for ~10 s: the running timer keeps counting, the Board resyncs after reconnecting;
   - sign in by magic link (mail arrives), claim the Show, invite or role-link a second person;
   - `/platform` System panel: database ok, worker ok, commands without 5xx.
4. Run the milestone's acceptance checks (`docs/ACCEPTANCE_CRITERIA.md`) where applicable.
5. Accepted → continue. Rejected → forward fix on `main`, new candidate.

## 3. Promote (GitHub, no deploy)

1. GitHub → Actions → **promote** → Run workflow: `sha` = the accepted full SHA, `confirm` = `PROMOTE`.
2. The workflow:
   - refuses a SHA without a successful `ci` run on `main`;
   - resolves the exact image digests;
   - moves the informational `prd` tag to them (no rebuild);
   - creates a GitHub Release `prd-<date>-<sha7>` with the PRD image lines, the digests and the previous `prd` digests (rollback reference).
3. Optional: add required reviewers to the GitHub environment `production` for an extra approval.

## 4. PRD deploy (manual, on the NAS)

Before:

1. Check that no live show is running on PRD (`/platform` System panel: realtime connections; ask the users). When in doubt, wait.
2. Read the release's migrations (`packages/db/migrations/` since the previous PRD SHA). All V1 migrations are additive; a migration that is not must be planned separately.
3. Backup by hand: `cd /volume1/docker/klockr-prd && docker compose exec backup klockr-backup`. It must end with `backup ok`.

Deploy:

1. In the `klockr-prd` Composer project, replace the SHA in all four image lines with the promoted SHA (copy them from the GitHub Release).
2. Redeploy the project. `migrate` applies pending migrations; server, worker and web start after it succeeded.

After the deploy:

1. `migrate` exited (0); all services healthy; `curl -s http://127.0.0.1:4200/health` reports the promoted SHA.
2. On `https://klockr.live`: open the start page, create a Quick Timer, open its Board in a second browser, start/stop. Delete nothing: anonymous test Shows expire by themselves.
3. Watch the logs for a few minutes: `docker compose logs -f server worker` (no `error`, no failed migrations).
4. Record the result (date, SHA, who, outcome) as a comment on the GitHub Release.

## Failure

- **`migrate` fails:** server, worker and web of the new version do not start; the old containers have already stopped. Read `docker compose logs migrate`. Do not reset or recreate the database. Either fix forward (new candidate through ACC), or roll back the images (below) if the migration did not apply.
- **New version unhealthy or broken, migrations applied:** V1 migrations are additive, so the previous images run on the new schema. Roll back by putting the previous SHA (GitHub Release "Previous `prd` digests", or the previous `prd-…` release) in the four image lines and redeploy. Then fix forward.
- **Data damaged:** stop, preserve logs, restore by [`RUNBOOK_BACKUP_RESTORE.md`](RUNBOOK_BACKUP_RESTORE.md). Never improvise destructive SQL on PRD.
- Preserve logs (`docker compose logs --no-color > /volume1/docker/klockr-prd/incident-<date>.log`) and the release identifiers for diagnosis.
