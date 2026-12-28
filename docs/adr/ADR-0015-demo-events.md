# ADR-0015 — Demo Events

**Status:** Accepted (decided 2026-12; step 1 implemented 2026-12-28)

## Context

The product owner wants to show a complete production (rooms, speakers, workshops, FOH, backstage, door and hall screens) to prospects: first on ACC, later as an offer to customers on PRD and eventually as self-service. ACC and PRD run the same images. A demo must always look alive, be free to break, and never touch real Shows or Events.

## Decision

1. **A demo is an ordinary anonymous Event** with four Shows, built from a template in the domain (`packages/domain/src/demo`, "Lichtspoor 2027"; all names are fictional), plus a marking row `demos`. There is no separate demo mode in the timer, Queue or Board code.
2. **One copy per customer.** Visitors of different links never see each other.
3. **The link is an Event-scoped role link** (role Master, 14 days, made by the system; the 7-day limit stays for role links people make). Its secret travels in the URL fragment (`/demo#token=…`), is stored as a hash and is shown once. As with every role link, it cannot manage members, role links or API credentials, and cannot claim the Event.
4. **Opening is an explicit click**, so that a mail scanner does nothing. The first opening plans the day around that moment (about 72 minutes in); later openings change nothing.
5. **Board links are derived** (HMAC-SHA256) from the link secret, one per Board. Only hashes are stored; the QR codes are drawn in the browser. They end with the demo.
6. **"Start the day again"** puts the template back in place: same ids and links, higher revisions, planned around now. It happens only when someone asks for it and confirms. It works only on an Event with a marking whose grant is the presented link; a real Event is always refused. Shows that do not belong to the template are detached, never deleted; a template Show that the visitor took out of the Event is left alone and replaced.
7. **Runtime switch.** `KLOCKR_DEMOS` on `server`, off by default: without it the routes do not exist and the portal shows no section. On in ACC, off in PRD.
8. **Platform capability** `platform.demo.manage` (Admin, Owner) to make demos; `platform.read` lists them. Creation is a platform audit record (`demo.create`), a restart an Event audit record (`demo.restart`).
9. **Clean-up** is the normal anonymous lifecycle (ADR-0013): after the link expires, grace and purge; the marking goes with the Event.

## Consequences

- The demo bar shows only on management views, recognised by a readable marker cookie without a secret. Boards look exactly like real Boards.
- A lost link cannot be shown again: make a new demo.
- Everyone with a customer's link shares that customer's copy, with Master rights in it.

## Not in step 1

Mail to the customer, automatic reset after 48 hours (on opening), extending and withdrawing, switching on in PRD (step 2); self-service on the landing page (step 3); all-rooms timeline, a demo as the start of an own Event, English content (step 4).

## Alternatives considered

- **One shared demo:** visitors disturb each other, and a reset hits someone in the middle of a presentation.
- **A demo flag on Event or Show:** puts demo rules in the core model; a separate marking keeps them out.
- **Reset by a timer in the worker:** changes screens while someone presents.
