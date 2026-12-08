# Realtime and offline behavior

## Authoritative state

The server-side Show State is authoritative.

Clients receive:

1. an authoritative snapshot;
2. ordered state-change events;
3. periodic/reconnect validation as needed.

Each snapshot/event should include a monotonic revision/sequence so clients can reject stale updates.

## Do not stream ticks

A running timer should be represented by state plus timestamps. Clients render each visible tick locally.

Example broadcast:

```json
{
  "timerId": "...",
  "state": "running",
  "anchorTime": "...",
  "durationMs": 1200000,
  "adjustmentMs": 0,
  "revision": 42
}
```

The exact wire shape may differ; the principle must not.

## Clock synchronization

Clients need a lightweight server-time offset estimate so independent screens render closely aligned values.

Do not assume every device clock is accurate.

## Reconnect

On reconnect:

1. mark connectivity as recovering;
2. request/receive authoritative snapshot;
3. compare revision;
4. replace stale local structural/runtime state;
5. correct visible timer gracefully;
6. resume event stream.

Avoid a jarring full-screen reset if only a small timer correction is required.

## Display Board offline behavior

During a brief outage:

- keep the existing layout;
- continue deriving the running timer from the last known authoritative state;
- do not display a blocking spinner;
- optionally show subtle reconnect status depending on Board type.

## Operator/Master offline behavior

In V1, a disconnected control UI is effectively read-only for central mutations.

It may continue showing locally derivable timer state, but START/END/move/etc. must not be presented as successfully committed without server confirmation.

This avoids later conflict reconciliation during a live show.

## Multiple server instances

V1 can begin with a single authoritative realtime process if deployment constraints allow it. The application boundary must permit a distributed pub/sub/state coordinator later without changing domain commands.

## Event semantics

Prefer domain/application events for discrete transitions:

- timer started/paused/resumed/stopped/adjusted;
- Queue Item ended (END / NEXT);
- current item changed;
- schedule projection changed;
- message published/cleared;
- lock changed;
- Board/Device presence changed.

Do not treat WebSocket transport events as the domain model itself.

## Implementation (M1)

- **Transport:** Socket.IO 4.8 attached to the Fastify HTTP server, path `/realtime`, one authoritative server instance, no Redis. Chosen because the accepted baseline asks for a Socket.IO-class transport and it provides automatic reconnect with backoff, rooms (one per Show), acknowledgements (used for clock probes) and an HTTP long-polling fallback for restrictive venue networks, without extra infrastructure.
- **Read channel only.** Mutations are HTTP commands (`POST /api/v1/shows/:showId/commands`) through `packages/application`; the socket only delivers state.
- **Wire events** (`packages/contracts/src/realtime.ts`): on every connect/reconnect the server sends a full snapshot (`show.snapshot` for Operators, `board.snapshot` for Boards); after each committed transition it sends `timer.state` (a timer snapshot with `revision` and `serverTime`). No ticks are sent.
- **Ordering:** clients keep the snapshot with the highest `revision` (`apps/web/lib/timer-sync.ts`); an equal revision (reconnect) is accepted, older ones are dropped.
- **Clock offset:** clients send `clock.ping` with an ack (on connect and every 15 s); the NTP-style midpoint of the lowest-RTT sample in a small window is used, with 150 ms hysteresis so jitter never makes the display jump. Before the first ping completes, the snapshot's `serverTime` seeds the offset.
- **Projection:** clients render `deriveTimer(lastSnapshot, Date.now() + offset)` from `@klockr/domain` about 10 times per second. This is presentation only.
- **Board during an outage:** keeps rendering from the last snapshot; a small `RECONNECTING` marker appears; no loader or error page after the first sync.
- **Operator during an outage:** `RECONNECTING` (then `OFFLINE` after 10 s) status chip, a full-width banner, and all controls disabled. The UI never applies a command optimistically; state changes only on server confirmation (HTTP response or realtime event).
- **Reconnect:** the client is `connected` only after the post-reconnect snapshot arrived; if nothing changed the revision is equal and nothing visibly moves; if the server state differs, the newer revision replaces local state immediately (a real correction).

## Implementation (M2)

- **Rooms:** operators (`show:<id>:operators`), all Boards of a Show (`show:<id>:boards`, timer transitions) and each Board (`board:<id>`, its projection).
- **Queue changes:** every committed Queue command publishes one `queue.state` (the full Queue projection with derived `nextItemId`, lifecycle, effective thresholds and item timers) to operators and one fresh `board.snapshot` (current item title/subtitle, effective thresholds, current timer) to each Board. Boards therefore follow Current automatically; no polling, no ticks.
- **Two orderings:** Queue/Board projections are ordered by the Queue `revision` (`queueRevision` on Boards); timers by their own `revision`. Clients drop older messages (`apps/web/lib/live-state.ts`). A Queue snapshot never rolls a timer back to an older revision received earlier; a timer of an item that no longer has a timer in the newest Queue snapshot is ignored (and forgotten, so a re-created timer starting at revision 0 is accepted).
- **Boards never receive** the Queue, notes, tags or other items.
- Commands are still HTTP-only; the HTTP response carries the same authoritative Queue (or timer) snapshot and is fed through the same revision gate, so a fast response and the realtime event can arrive in any order.

## Implementation (M3)

- Timer transitions are now commits of the Queue aggregate (they also record actual start). Each transition sends `timer.state` and one `queue.state` (and a fresh Board projection); no schedule events are sent per second.
- Clients recompute the projected schedule locally from the newest Queue snapshot at render time; the projection of a running item is exact from its timestamps, so observers with slightly different clock offsets agree.

## Implementation (M4)

- Operators receive `show.snapshot` on connect and `show.state` on every committed change (gated by Show revision), plus `timer.state` transitions (gated by timer revision).
- Boards receive only their own scoped `board.snapshot` on every committed change (gated by Board `version`); raw `timer.state` events are no longer sent to Boards because they could leak items outside the Board's sources/audience.
- Boards keep rendering all running timers (single and multi-Queue) from the last snapshot during an outage, show a subtle RECONNECTING, extrapolate offset/agenda times via `growsAfter`, expire Messages locally, and resynchronise to an authoritative snapshot on reconnect (E2E tested with two Boards).

## Implementation (M5)

- New handshake roles: `event` (Event owner cookie) → `event.state` on connect and after every Event change, every committed change of a Show placed in the Event, and every Device change/presence change; `device` (Device credential) → `device.snapshot` (identity + assigned Board projection) and the Board's `board.snapshot` stream. Operators of a Show may authenticate with the Event cookie as well.
- Event/Room Boards receive `board.snapshot` whenever the Event or one of its Shows changes (version = server time, monotonic).
- Reassignment moves a Device's sockets to the new Board room and resends `device.snapshot` — no reconnect. Revocation (Device or share link) sends `access.revoked` and disconnects; the client stops reconnecting and shows its revoked state.
- Device presence is in memory on the single realtime server (online = connected socket); `last_seen_at` is persisted sparsely. Displays pair by short polling (every 2 s) only while the pairing screen is open.

## Implemented in M6

- `access.state`: per management socket (never broadcast), on connect and when the principal's access changes; drives UI gating.
- `access.revoked { reason: 'access_revoked' }`: a role link was revoked or a membership removed; the client stops reconnecting and shows "Access ended".
- (6d) Sockets opened during a support impersonation also join `impersonation:<admin>`; ending the impersonation closes them with `access_revoked`.
