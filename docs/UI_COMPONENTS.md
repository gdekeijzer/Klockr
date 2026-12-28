# KLOCKR UI component contract

Status: V1 baseline

This document defines the reusable UI primitives Claude should build toward. It is intentionally behavioral: exact implementation may evolve, but semantics and state distinctions must remain stable.

See also:

- `DESIGN_SYSTEM.md`
- `UI_REQUIREMENTS.md`
- `TIMER_ENGINE.md`
- `QUEUES_SCHEDULING.md`

## 1. App Shell

Responsibilities:

- product navigation;
- context switcher (Event / Show where applicable);
- current wall clock;
- connectivity indicator;
- current user/access context;
- global live status where applicable.

Do not overload the App Shell with show editing controls.

Implementation (V2): `apps/web/components/chrome/AppHeader.tsx` is the one shared header of the Show and Event frames — logo, view tabs (segmented, active view filled blue), context path (Event / Room / Show), status chips (access, connection, unlock requests) and the wall clock. `OfflineBanner` and `AccessNotice` (no access / revoked / refused view) live beside it.

## 2. Status Chip

Canonical semantic variants:

- `neutral`
- `info`
- `success`
- `warning`
- `critical`
- `offline`

Examples:

- RUNNING
- ON TIME
- +03:12 BEHIND
- WARNING
- OVERTIME
- OFFLINE
- LOCKED

A chip must carry text/icon semantics in addition to color.

## 3. Timer Display

Inputs should conceptually include:

- effective timer state;
- display value;
- duration/target where applicable;
- warning/critical/overtime state;
- Board presentation policy;
- connectivity freshness.

It must not own authoritative timer math.

Variants:

- `operator-primary`
- `operator-secondary`
- `speaker`
- `compact`

The same Timer Display must be able to render normal state in white and warning/overtime states in configured colors.

## 4. Timer Progress

Represents elapsed/remaining progression.

Rules:

- configurable hidden/visible per Board;
- may change state color at thresholds;
- must not be the only warning mechanism;
- does not imply authoritative timing on its own.

## 5. Transport Bar

Required operational actions where permitted:

- START / RESUME;
- PAUSE;
- STOP;
- END/NEXT;
- PREVIOUS/NEXT if the relevant workflow exposes them;
- configured time adjustment shortcuts.

STOP and END/NEXT require different labels, icons and action contracts.

Implementation (V2): one full-width bar under Current/Next with three separated groups — timer (START/RESUME/RESTART green with a play icon, PAUSE neutral with a strong edge, STOP TIMER neutral with a square), adjust (±10/±30 s), item (END outlined with a check; END + NEXT filled KLOCKR blue with a skip icon and its destination). Live-control targets are 56px high.

## 6. Time Adjustment Control

Supports preset deltas and potentially a custom delta.

Examples:

- -30s
- -10s
- +10s
- +30s
- -1m
- +1m
- custom

The UI shows the actual requested adjustment before a dangerous/large change when confirmation is warranted.

## 7. Current Item Card

Displays selected live projection data such as:

- title;
- speaker/subtitle;
- room/area tag;
- duration;
- target end;
- relevant override marker.

`Current` is a semantic property and is not synonymous with `running`.

## 8. Next Item Card

Shows the next projected operational item for the active Queue/context.

It may show:

- title;
- duration;
- target start;
- room;
- schedule delta.

## 9. Queue Table / Rundown

Core desktop representation for Operator/Master list mode.

Must support:

- current marker;
- selected state;
- running state;
- complete/scheduled state;
- warning/conflict state;
- lock state;
- relation marker;
- override marker;
- drag handle in edit-capable contexts.

Operator may receive a reduced interaction set compared with Master.

## 10. Multi-Queue Timeline

Master-focused component.

Must support peer lanes such as:

- Program;
- Stage;
- Audio;
- Lighting;
- Video.

Required concepts:

- planned time axis;
- queue lanes;
- item blocks;
- current/now playhead where relevant;
- relations/offset visualization;
- pending/live schedule changes;
- locks;
- selection;
- drag/move when permitted.

Do not imply that a relation creates a nested parent/child Queue hierarchy.

Implemented (GUI pass 2026-12-10): the operator chooses the zoom (4, 8, 16 or 32 px per minute; default 8, remembered per browser, never automatic). A block too narrow for its title (< 96px) grows to its full title on hover or keyboard focus and sits above its neighbours; its start position never changes. Every block carries its full title as accessible name.

## 11. Event Tree

Master navigation/editor tree:

- Event;
- optional Rooms/Areas;
- Shows;
- Queues;
- Groups/Items where useful.

Supports expansion, selection, drag/drop where permitted, locks and duplication.

Do not make Event or Room mandatory for standalone Shows.

## 12. Inspector Panel

Master configuration surface for the selected object.

Must expose:

- effective values;
- inheritance source;
- override state;
- permissions/lock constraints;
- relations;
- relevant Devices/Boards.

Avoid hidden auto-save ambiguity during dangerous live edits. Live-impacting edits need clear state/feedback.

Implemented layout (GUI pass 2026-12-10): short fields sit in a two-column grid (Subtitle · Timer duration, Start · Tags, Group · Active); Save and Duplicate share one row; delete stays separated. Less-used sections fold (native `<details>`): Warning thresholds, Related across Queues, Visible on Boards and the Audit trail. A folded section's summary line always shows the effective value and its source (e.g. `Warning ≤ 20 % · Critical ≤ 5 % · Show default`, `2 relations · anchor of 1`, `All audiences`, last audit entry), so folding never hides an override. Schedule and Lock stay unfolded (live-impacting). Open/closed is a per-browser preference, not Show data.

## 13. Board Renderer

A Board renderer consumes data/state and a Board configuration.

It must not contain Show business logic.

V1 configuration should cover at minimum:

- component visibility;
- constrained layout/order;
- typography sizing;
- logo/background;
- timer state appearance;
- progress visibility/appearance;
- source/filter;
- low-light settings;
- message region.

Sizing (2026-12-12): the Board is a CSS size container; all Board typography and spacing use container units (`cqw`/`cqh`), so the scaled preview in the Boards view and a full-screen output render identically. Timer digits are also capped by their character count (`--chars`), so long values such as `136:40:42` (hours, long overtime) always fit the Board width.

## 14. Ad-hoc Message Overlay

For urgent operator messages such as `WRAP UP`.

Properties may include:

- text;
- audience/destination;
- severity/style;
- manual clear;
- optional timeout.

This is not a Queue Item.

## 15. Lock Indicator and Lock Actions

Must represent:

- unlocked;
- locked;
- request unlock available;
- emergency override available/used.

Emergency Override requires explicit confirmation and permission; audit behavior is defined elsewhere.

## 16. Override Indicator

Compact marker for inherited-setting overrides.

On interaction/details it exposes:

- current effective value;
- source level;
- inherited value where useful;
- reset action where permitted.

## 17. Connectivity Indicator

Operator/Master variants should clearly support:

- connected;
- reconnecting;
- offline.

Board variant should be minimal and must not replace the active timer display during a brief disconnect.

## 18. Schedule Delta Indicator

Represents schedule relationship such as:

- ON TIME;
- +03:12 BEHIND;
- -01:20 AHEAD.

It may also surface next fixed anchor/recovery context but must not silently apply recovery.

## 19. Empty and first-run states

First-run UI must preserve the IKEA-afwasborstel principle.

Quick Timer first-run should not present an empty enterprise dashboard. It should ask for the minimum required information to run a timer.

## 20. Demo Events (ADR-0015)

- Demo bar (`components/demo/DemoBar`): one line under the header of Show and Event management views, neutral surface with a blue edge (information, not an operational state), with a link to the demo page and "Start the day again". Never on Boards.
- "Start the day again" always asks for confirmation in place, and says that the changes are undone.
- Demo page (`/demo/{eventId}`): one tile per place to stand, with the real Board renderer as a live preview, "Open", and a QR code on request. Previews are decorative for assistive technology; the tile text carries the meaning.
- Landing line (`components/demo/StartDemo`): "Want to see a full event first? Step into a running demo" under the main actions, as a text link, never a second primary button. Shown only while the server offers demos; its place is reserved, so the page does not jump.

## 21. Component implementation rule

Before introducing a new visual component, Claude should check whether the concept belongs in this component contract or composes existing primitives. Avoid one-off UI variants that encode business rules differently per screen.
- Own Event (`components/demo/OwnEvent`): on the demo page, behind a button; name, start and timezone. Leads to the Event Dashboard of the new Event.

## 21. Event Timeline

`/event/{eventId}/timeline`: all Rooms on one time axis, for everyone who may read the Event.

- One lane per Show (its Primary Queue), in Room order, then Shows without a Room; an active Room without a Show keeps an empty lane. The label has Room, Show and the ahead/behind chip.
- Same visual language as the Master timeline: dashed outline = planned, filled = projected, CURRENT, DONE and FIXED in words, a blue line for now. An item opens the Operator view of its Show; nothing on this page changes a Show.
- Times are the server's projection, refreshed on every change and every 30 seconds; offline, the last confirmed state stays. An overrunning current item reaches to now.
- One day at a time in the Event timezone; a day choice appears when the Event has more days. It opens on today, else on the next day with items, and brings now into view once.
