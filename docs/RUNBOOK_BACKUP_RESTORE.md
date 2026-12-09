# Runbook — backup and restore (ACC and PRD)

Policy (OPEN_QUESTIONS #27, decided 2026-12-09): **a logical backup every night at 03:30 (Europe/Amsterdam), 14 daily dumps kept on the NAS, every Sunday an automatic restore test**, plus an off-NAS copy that the operator arranges with the UGREEN backup app. Commands below are for PRD (`/volume1/docker/klockr-prd`); for ACC use its project directory.

## How it works

The `backup` service in each Compose project (`deploy/{acc,prd}/compose.yml`, image `postgres:18`):

- writes `pg_dump -Fc` to `/backups/klockr-YYYYMMDD-HHMMSS.dump` (host: `…/db/backups`);
- counts a dump only when `pg_restore --list` can read it; a failed dump leaves no file;
- on Sundays restores the new dump into a scratch database `klockr_restore_test` on the same server, counts its Shows, and drops it again;
- after a successful backup, deletes dumps older than 14 days (`BACKUP_KEEP_DAYS`); a failing backup never deletes older dumps;
- writes `/backups/.last-success`; the container is **unhealthy** when there was no successful backup for 26 hours;
- logs `backup ok: <file> (<size>)`, `restore test ok: <file> (<n> shows)` or `backup FAILED` / `restore test FAILED`.

Settings in the Compose file: `BACKUP_AT` (`03:30`), `BACKUP_KEEP_DAYS` (`14`).

Dumps are **not encrypted** by KLOCKR. They contain account e-mail addresses and Show content, so protect the backup share and the off-NAS copy (an encrypted UGREEN backup task or destination).

## Daily check

- Composer: `backup` is **healthy**.
- `docker compose logs --tail 20 backup`: a `backup ok` from last night, a `restore test ok` from last Sunday.
- `ls -la /volume1/docker/klockr-prd/db/backups`: about 14 `klockr-*.dump` files.

## Backup by hand (e.g. before a release)

```sh
cd /volume1/docker/klockr-prd
docker compose exec backup klockr-backup                  # dump + check
docker compose exec backup klockr-backup --restore-test   # plus a restore test
```

## Restore

Restore only deliberately, outside a live show. The dump replaces the **entire** database: everything after the dump time is lost (RPO up to 24 hours).

1. Choose the dump: `ls -la /volume1/docker/klockr-prd/db/backups`.
2. Make a safety dump of the current state, even when it is damaged: `docker compose exec backup klockr-backup`.
3. Stop the application so nothing writes (the `db` keeps running):

   ```sh
   docker compose stop web server worker backup
   ```

4. Replace the database:

   ```sh
   docker compose exec db dropdb -U klockr klockr
   docker compose exec db createdb -U klockr klockr
   docker compose exec db pg_restore -U klockr -d klockr --no-owner /backups/<file>.dump
   ```

5. Start everything again: `docker compose up -d`. `migrate` applies any migrations that are newer than the dump.
6. Check: all services healthy, `/health/ready` ok, open a known Show on the site.
7. Record the restore (when, which dump, why).

### Restore test without touching the live database

```sh
docker compose exec db createdb -U klockr klockr_restore_manual
docker compose exec db pg_restore -U klockr -d klockr_restore_manual --no-owner /backups/<file>.dump
docker compose exec db psql -U klockr -d klockr_restore_manual -c 'select count(*) from shows'
docker compose exec db dropdb -U klockr klockr_restore_manual
```

### Restoring a single Show or account

Not supported as a procedure in V1. Anonymous Shows that were cleaned up within 30 days are restored without a backup via `/platform` → Anonymous cleanup → Restore… (ADR-0013).

## Off-NAS copy

Set up a UGREEN backup task (another disk, NAS or cloud) for `/volume1/docker/klockr-prd/db/backups` (and the ACC directory if you want it), daily after 04:00, ideally encrypted and with its own retention. Test once a quarter that a dump from the copy can be restored (restore test above).
