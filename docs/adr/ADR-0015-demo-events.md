# ADR-0015 — Demo Events

**Status:** Accepted (decided 2026-12; steps 1 to 4 implemented 2026-12-28)

## Context

The product owner wants to show a complete production (rooms, speakers, workshops, FOH, backstage, door and hall screens) to prospects: first on ACC, later as an offer to customers on PRD and eventually as self-service. ACC and PRD run the same images. A demo must always look alive, be free to break, and never touch real Shows or Events.

## Decision

1. **A demo is an ordinary anonymous Event** with four Shows, built from a template in the domain (`packages/domain/src/demo`, "Lichtspoor 2027"; all names are fictional), plus a marking row `demos`. There is no separate demo mode in the timer, Queue or Board code.
2. **One copy per customer.** Visitors of different links never see each other.
3. **The link is an Event-scoped role link** (role Master, 14 days, made by the system; the 7-day limit stays for role links people make). Its secret travels in the URL fragment (`/demo#token=…`), is stored as a hash and is shown once. As with every role link, it cannot manage members, role links or API credentials, and cannot claim the Event.
4. **Opening is an explicit click**, so that a mail scanner does nothing. The first opening plans the day around that moment (about 72 minutes in); later openings within 48 hours change nothing (see 10).
5. **Board links are derived** (HMAC-SHA256) from the link secret, one per Board. Only hashes are stored; the QR codes are drawn in the browser. They end with the demo.
6. **"Start the day again"** puts the template back in place: same ids and links, higher revisions, planned around now. It happens only when someone asks for it and confirms. It works only on an Event with a marking whose grant is the presented link; a real Event is always refused. Shows that do not belong to the template are detached, never deleted; a template Show that the visitor took out of the Event is left alone and replaced.
7. **Runtime switch.** `KLOCKR_DEMOS` on `server`, off by default: without it the routes do not exist and the portal shows no section. On in ACC; in PRD the operator switches it on when the product owner decides.
8. **Platform capability** `platform.demo.manage` (Admin, Owner) to make demos; `platform.read` lists them. Creation is a platform audit record (`demo.create`), a restart an Event audit record (`demo.restart`).
9. **Clean-up** is the normal anonymous lifecycle (ADR-0013): after the demo ends, grace and purge; the marking goes with the Event. A demo that has not ended is never cleaned up.

10. **48 hours (step 2).** An opening of the link 48 hours or more after the day was last started starts the day again, without a question. Only opening the link does this: a screen that is in use, or a reload of the demo page, never resets. The open page, the demo page and the mail say so.
11. **Mail (step 2).** Staff may mail the link, through the existing outbox, in Dutch like the content. The customer's address is on the marking for the portal list, is erased 30 days after the demo ends, and is not in the audit trail.
12. **New link (step 2).** For a link that got lost or never arrived: the same demo gets a new secret. The old link, its sessions, Board links and QR codes stop, because the old secret is not stored and cannot be sent again.
13. **Extend and withdraw (step 2).** Extending moves the end to 14 days from now, also for an ended demo that is not cleaned up yet; the link stays the same. Withdrawing revokes the link and soft-deletes the Event at once; open screens are cut off. Both need `platform.demo.manage` and are audited (`demo.extend`, `demo.withdraw`, `demo.link`). No step-up: a demo holds no customer data of value and a new one takes seconds.
14. **Self-service (step 3).** Where demos are on, the landing page offers one: a line under the main actions, the Quick Timer stays first. A click makes the visitor's own copy, already under way, without an account or address. The link secret exists only in that browser's cookie. It lives once, 48 hours, and is then closed; the data follows the normal clean-up. The same browser goes on with the demo it has instead of getting a second one.
15. **Limits (step 3).** Five new demos per client address per 24 hours (in the memory of the one server, so a restart clears it) and 50 self-service demos alive at a time; beyond that the page says to try later. Every start counts as an abuse signal. A visitor who shares an address with many others (a venue, an office) shares the five.
16. **Off switch (step 3).** Settings has "Self-service demos" (`platform.settings`, reason, step-up, audited), on by default where demos are on. Pausing anonymous creation closes it too. Demos that run continue. Staff sees self-service demos after the customer demos, without a name, and can only withdraw them.
17. **Language (step 4).** A demo is in Dutch or English: staff chooses, the homepage follows the browser. The language is on the marking and covers the content and the mail; the interface of KLOCKR stays English. The English texts are a translation of the one template, so keys, times and people are the same, and a test fails when a text has no translation.
18. **Own Event (step 4).** From the demo page a visitor may begin a real Event: a new anonymous Event with the Rooms, Shows, Queues, relations and Boards as they are in the demo at that moment, clean and idle, with every planned time moved to the chosen start. Links, Devices, locks, messages and the marking are not copied, so it is not a demo and cannot be restarted. The demo does not change. It follows the rules of any anonymous Event (creating browser, 7 days, can be claimed, "Pause anonymous creation", abuse signal `anonymous_event`).
19. **All-rooms timeline (step 4).** Not a demo feature: every Event has a Timeline tab, a read-only view of the Primary Queue of each Show in Room order. See UI_COMPONENTS.

## Consequences

- The demo bar shows only on management views, recognised by a readable marker cookie without a secret. Boards look exactly like real Boards.
- A lost link cannot be shown again: make a new link for the demo.
- Everyone with a customer's link shares that customer's copy, with Master rights in it.

## Alternatives considered

- **One shared demo:** visitors disturb each other, and a reset hits someone in the middle of a presentation.
- **A demo flag on Event or Show:** puts demo rules in the core model; a separate marking keeps them out.
- **Reset by a timer in the worker:** changes screens while someone presents.
