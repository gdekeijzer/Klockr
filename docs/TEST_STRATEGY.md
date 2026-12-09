# Test strategy

## Test pyramid

### Domain unit tests — highest priority

Pure, fast and deterministic tests for:

- countdown derivation;
- pause/resume;
- overtime;
- adjustment semantics;
- STOP vs END;
- start/end behavior combinations;
- next eligible item / skipped items;
- warning threshold inheritance;
- Strict/Sliding scheduling;
- fixed anchors;
- relative Queue relationships;
- permissions;
- locks/emergency override.

All time-sensitive tests use a fake Clock.

### Application/integration tests

- command handlers + repositories;
- transaction rollback;
- idempotency;
- optimistic revision conflicts;
- anonymous claim lifecycle;
- device pairing/revocation;
- share grant scope;
- cleanup safety.

### Realtime tests

- snapshot then ordered events;
- stale event rejection;
- reconnect snapshot;
- multiple clients/Boards;
- multiple simultaneous timers;
- clock offset correction;
- temporary disconnect with local Board continuation.

### Browser E2E

Critical journeys:

1. anonymous New Timer -> START -> Speaker Board;
2. add multiple Queue Items -> current/next -> END/NEXT;
3. warning/critical/overtime presentation;
4. Strict show reports behind after overrun;
5. Sliding change shows controlled shift state;
6. linked Audio cue keeps relative offset;
7. lock blocks edit; permitted emergency override works/audits;
8. pair Device and assign Board;
9. disconnect/reconnect Speaker Board;
10. claim anonymous Show into account.

## Regression fixtures

Maintain representative Shows:

- simple speaker day;
- single-tent day program;
- three-room conference;
- multi-queue Program/Audio/Stage example;
- overtime/fixed-anchor stress Show.

## Performance/soak

Before MVP release measure:

- many simultaneous Board connections;
- long-running timers;
- repeated reconnects;
- busy multi-queue Show updates;
- Event Dashboard fan-out.

Do not invent hard performance promises before representative load testing; instrument first, then set release SLOs.

## Implemented in M7

- **Accessibility:** `apps/web/e2e/accessibility.spec.ts` (axe-core, WCAG 2.1 A/AA) on eight main surfaces (since the V2 GUI pass `/` is the landing page, so "start" covers it); design-token contrast unit test (`packages/ui/src/tokens.test.ts`); naming rules of the shared logo/icon primitives (`apps/web/components/brand.test.ts`).
- **Visual reference run (not CI):** `apps/web/visual/screenshots.spec.ts` with `playwright.visual.config.ts` seeds a demo Event/Show through the public API against a running local stack and writes `docs/design/screenshots/` plus the landing product renders in `apps/web/public/product/`. Use a production build (`pnpm build`, then the built server and `next start`) so the dev overlay is not captured.
- **E2E regression:** the ten critical journeys above are covered by the Playwright suite (`apps/web/e2e/*.spec.ts`, 20 tests), plus M7 checks for security headers and the platform System panel; CI runs it on every push.
- **Boundary hardening:** `apps/server/src/http/hardening.test.ts` (content type, malformed and oversized bodies, generic 500, per-client rate limits).
- **Load / reconnect / soak:** `apps/server/scripts/load-realtime.mjs` starts the built server and measures Board connect time, command → Board fan-out latency, a full server restart with all Boards reconnecting, and a soak phase with memory samples. Results and the resulting operating limits: `docs/reviews/2026-12-09-m7-load-test.md`. Run it before a release that touches realtime, and on ACC-like hardware before raising expectations.

