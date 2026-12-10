# GUI / brand pass V2 — comparison with the V2 references (2026-12-09)

Scope: visual/product-UX pass on the M7 code (`CLAUDE_GUI_BRAND_PASS.md`, reference pack V2). No domain, API, realtime, permission or deployment behaviour changed. References: `docs/design/assets/*-v2.png`. Screenshots of the implemented state: `docs/design/screenshots/` (production build, demo data seeded by `apps/web/visual/screenshots.spec.ts`; names are fictional).

## Shared design system / chrome

| V2 reference                                                 | Implemented                                                                                                                               |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Near-black canvas, charcoal slate surfaces, subtle borders   | Tokens re-tinted (canvas `#07090D` … border `#232B38`); new `accent.blueSelected`; AA contrast still guarded by the token test            |
| Blue K logo + KLOCKR wordmark                                | Vector `Logo`/`LogoMark` (React + `public/brand/*.svg`), favicon `app/icon.svg`; used in app header, Boards, landing, auth/standalone pages |
| Outline icon family                                          | `components/Icon.tsx` (24px grid, 1.75 stroke, decorative by default)                                                                     |
| Role pill + context + Live + clock in one bar                | Shared `AppHeader` for Show and Event frames: segmented view tabs (active = filled blue), Event / Room / Show path, chips, clock          |
| Chips "● Live"                                               | Chips with a light state tint, dot + text (meaning never by colour alone)                                                                  |

## Operator (`operator-running.png`, `operator-warning.png`, `operator-overtime.png` vs `klockr-operator-view-v2.png`)

Matches: Current dominates with the timer beside a fact column; Next on the right with a blue edge; one full-width transport row (START/PAUSE · STOP · END + NEXT in blue) directly under it; rundown table (#, title, planned, duration, status) with the current row highlighted; left state edge on Current. The transport row is now above the fold at 1440×900 (before this pass it was below it).

Intentional differences:

- STOP is labelled **STOP TIMER** and the item group adds **END** next to END + NEXT (M2 semantics: END ≠ END + NEXT ≠ STOP).
- The adjust group (−30/−10/+10/+30) sits in the transport row; the reference has no adjust controls.
- The facts are Planned, Actual start, Projected end, Elapsed, Target, Adjustment (real M3 schedule data), not "Remaining/Overtime" — the timer itself shows remaining/overtime.
- Rundown tabs "Queues / Planning / Notes" from the reference do not exist; Queue tabs live in the sub-bar, planning lives in Master, notes show on Current.
- The left icon rail of the reference is not added: navigation is the header's view tabs. Messages, Speaker Board link, other running timers and the claim notice stay in a side column (M4–M6 functionality).

## Master (`master-timeline.png`, `master-list.png` vs `klockr-master-view-v2.png`)

Matches: navigation rail on the left (chrome background, selected node filled blue), dense workspace with List/Timeline segmented switch, lanes per Queue with a blue now-line, inspector/edit pane on the right.

Intentional differences:

- The reference shows an **Event-wide** room timeline. KLOCKR's Master is per Show (lanes = peer Queues); the Event-level overview is the Event Dashboard (`event-dashboard.png`). An Event timeline across Rooms would be a new feature, not styling.
- Devices / Boards / Shares stay on their own pages (Boards tab, Event "Devices & Boards"), not in the Master rail.

## Boards (`board-normal.png`, `board-warning.png`, `board-overtime.png`, `board-paused.png`, `board-message.png` vs `klockr-board-states-v2.png`)

Matches: near-black, huge white digits; amber in warning; red with `+` in overtime; restrained **blue progress** in the normal phase (was grey); KLOCKR logo small and muted top-left; explicit PAUSED / OVERTIME labels; WRAP UP message dominant with a red (urgent) edge.

Intentional differences:

- Title above the timer: the order is the Board's configured component order (constrained layout, M4), not changed for styling.
- No Room/Board name in the top-right corner: Board names are operator labels and may be internal; the projection does not carry a public room label.
- Timer digits stay Roboto Mono (slashed zero) per DESIGN_SYSTEM §4 instead of the reference's proportional-looking digits.
- Low-light mode now dims via token overrides instead of a `brightness()` filter.

## Other M7 screens (`event-dashboard.png`, `event-devices.png`, `show-boards.png`, `login.png`)

Same header, tokens and chips; button-like Operator/Master links with icons on Show cards; live Show cards with a green state edge; device summary as a quiet button-link; buttons never wrap their labels; auth/standalone pages carry the vector logo.

## Landing / product page (`landing-desktop.png`, `landing-desktop-full.png`, `landing-mobile.png`, `landing-mobile-full.png` vs `klockr-landing-product-v2.png`)

Matches: "Run your show. Keep everyone **on time.**" with blue accent, supporting line, primary **Start a timer** and secondary **Explore KLOCKR**, three proof points, real product renders in a device frame with a controlled blue light, header with Sign in + primary CTA.

Structure (`/`, same Next.js app): hero → **01 Start simple** (the real Quick Timer form, `#start`) → **02 Run the show** (Operator, `#operator`) → **03 Keep everyone informed** (Board states, `#boards`) → **04 Scale up** (Event dashboard + Master timeline, `#scale`) → closing CTA → footer. Links: `/login`, `/account`, `/event/new`, `/device` and on-page anchors only.

Intentional differences:

- No "Pricing" or "Support" navigation (no such pages exist; no dead links). Nav: Operator · Boards · Events; "Your Shows" and Sign in.
- CTA text "Start a timer" instead of "Start nu gratis" (English product UI; no pricing claim).
- Product images are real screenshots of the app (refreshed by the visual run), not a rendered laptop model.

## Responsive / accessibility

- axe-core WCAG 2.1 A/AA: no violations on the landing page, Operator, Master, Boards, Speaker Board, sign-in, new Event, Event dashboard and Device pairing (E2E). Fixed during the pass: END + NEXT hint contrast, `<dl>` structure of the fact rail.
- Operator collapses to one column below 1100px; the rundown hides time columns below 700px. Landing stacks below 960px and hides secondary nav below 520px.
- Focus ring unchanged (2px blue); live-control targets 56px; icons decorative unless titled.

## Remaining GUI/UX points (separate pass)

- ~~Master inspector forms and the Event "add" forms are still long vertical stacks~~ — done 2026-12-10: two-column inspector with foldable sections whose summary keeps effective value and source (inspector height at 1440×900 from ~2,570px to ~1,580px); Plan an Event uses regular form fields (it reused the 32px Quick Timer input) with Start/End side by side. The Event Dashboard add forms already sat side by side.
- ~~Timeline blocks of short items truncate~~ — done 2026-12-10: operator zoom (4–32 px/min) and narrow blocks expand on hover/focus.
- ~~People pages only received the shared tokens/logo~~ — done 2026-12-10: two columns (role links and members · API credentials), member and role-link rows on one line, scopes as a grid. `/platform` got its frame in 11b.
- Event-wide room timeline (as in the Master reference) would need a product decision (new view).
- Board corner context (room label) needs a decision on which name is public.
