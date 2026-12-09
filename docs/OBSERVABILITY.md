# Observability

## Structured logs

Every state-changing command should be traceable with fields such as:

- command/correlation ID;
- actor type/user/device/API client;
- Event/Show/Queue/Item IDs as applicable;
- command name;
- result/error code;
- revision before/after where useful;
- duration.

Never log secret tokens.

## Audit log vs debug log

Audit events are product/security records for meaningful actions such as:

- ownership claim;
- permission/member changes;
- share/device revocation;
- lock/emergency override;
- destructive deletion/cleanup;
- API credential creation/revocation.

Debug/operational logs are separate and may have shorter retention.

## Metrics to plan

- active realtime connections;
- reconnect rate;
- command success/failure/latency;
- revision conflicts;
- anonymous Show creation/cleanup;
- Device online/offline count;
- Board connection failures;
- external Action failures later.

## Health checks

At minimum distinguish:

- process alive;
- database ready;
- realtime service available.

## Client diagnostics

Master may later expose concise diagnostics such as device last seen, connection state, state revision and clock offset for support without overwhelming normal Operator UI.

## Implemented in M7 — slice 7b

- **Command log:** one structured `command` line per state-changing command (Show and Event command endpoints) with `reqId` (correlation), `command`, `showId`/`eventId`, `actorKind` (+ `impersonated`), `statusCode` and `durationMs`. Payloads are never logged (they may contain user text).
- **Server metrics** (in process, reset on restart; ADR-0009 single server): open realtime connections per role, connects/disconnects, rejected handshakes per reason, command results per HTTP status, p50/p95 command latency over the last 500 commands. Counts only.
- **Health:** `/health` = process alive; `/health/ready` = database (`select 1`) and realtime service attached (503 `degraded` otherwise). The web `/healthz` is unchanged.
- **Worker:** heartbeat row `worker_heartbeats` (version, start, last cycle with per-job result and duration) after every job cycle, and a heartbeat file checked by the image's Docker `HEALTHCHECK` (unhealthy when no cycle for 3 minutes). Failed e-mail deliveries are logged as warnings with the transport error.
- **Platform System panel** (`/platform`, `GET /api/v1/platform/system`, Platform Admins only): server version and uptime, database readiness, worker status (`ok` / `stale` after 3 minutes) and last cycle, realtime connections, rejected handshakes, command results and latency.
- Not yet: reconnect rate per client, Board connection failures per Board, external metrics export (Prometheus) and alerting.
